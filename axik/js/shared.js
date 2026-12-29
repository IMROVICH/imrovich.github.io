/* ============================================================
   SHARED CHATS (RPC + опрос, без публичного Realtime-канала)
   Доступ только по секретной ссылке (32 hex). Создаёт и изменяет
   чат только владелец (аккаунт Supabase); остальные читают.
   ============================================================ */
let sharedPollTimer = null;
let sharedPollId = null;
let sharedPollBusy = false;
const sharedTimers = new Map();
const pendingRemote = new Set();
const sharedGone = new Set();
const sharedPushWarned = new Set();

function currentShareLink(id){
  try {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('share', id);
    return u.href;
  } catch {
    return location.href.split('#')[0].split('?')[0] + '?share=' + encodeURIComponent(id);
  }
}
function sharedPayload(chat){
  const messages = (Array.isArray(chat.messages) ? chat.messages : [])
    .filter(m => m && !m.streaming)
    .slice(-200)
    .map(m => {
      const mid = safeMessageId(m.mid);
      if (!mid || (m.role !== 'user' && m.role !== 'assistant')) return null;
      // Явный белый список полей: фото, docText, docName и прочие локальные данные не уходят.
      const out = {
        mid,
        role: m.role,
        content: str(m.content, 100000),
        ts: Number(m.ts) || Date.now()
      };
      for (const k of ['cmd','webNote','model']) if (typeof m[k] === 'string' && m[k]) out[k] = str(m[k], 300);
      for (const k of ['forceWeb','error']) if (m[k] === true) out[k] = true;
      if (Array.isArray(m.sources)){
        out.sources = m.sources
          .filter(s => s && typeof s === 'object' && safeUrl(s.url)).slice(0, 6)
          .map(s => ({ url: safeUrl(s.url), title: str(s.title, 200), snippet: str(s.snippet, 400) }));
      }
      return out;
    })
    .filter(Boolean);
  return {
    title: str(chat.title, 120),
    removed: (Array.isArray(chat.removed) ? chat.removed : [])
      .map(safeMessageId).filter(Boolean).slice(-200),
    messages
  };
}
function applyShared(chat, data){
  if (!data || !Array.isArray(data.messages)) return;
  const removed = new Set([
    ...(Array.isArray(chat.removed) ? chat.removed : []),
    ...(Array.isArray(data.removed) ? data.removed.map(safeMessageId).filter(Boolean) : [])
  ]);
  const map = new Map();
  for (const raw of data.messages.slice(-200)){
    const m = normalizeMessage(raw);
    if (!m) continue;
    // из общих чатов никогда не принимаем вложения и тексты документов
    delete m.image; delete m.docName; delete m.docText;
    map.set(m.mid, m);
  }
  // локальные копии главнее: в них остаются свои фото и документы
  for (const m of chat.messages) map.set(m.mid, { ...map.get(m.mid), ...m });
  chat.messages = [...map.values()].filter(m => !removed.has(m.mid)).sort((a, b) => a.ts - b.ts).slice(-200);
  chat.removed = [...removed].slice(-200);
  const title = str(data.title, 120).trim();
  if (title) chat.title = title;
  if (typeof data._canWrite === 'boolean') chat.sharedCanWrite = data._canWrite;
}
async function fetchShared(id){
  if (!sb || !isShareId(id)) throw new Error('Некорректная ссылка');
  const { data, error } = await sb.rpc('axik_share_get', { p_id: id });
  if (error) throw error;
  return data;
}
async function refreshShared(id){
  if (!sb || !isShareId(id)) return;
  if (generating){ pendingRemote.add(id); return; }
  if (sharedPollBusy) return;
  sharedPollBusy = true;
  try {
    const data = await fetchShared(id);
    const chat = chats.find(c => c.sharedId === id);
    if (!chat) return;
    if (!data){
      if (!sharedGone.has(id)){
        sharedGone.add(id);
        toast('Совместный чат удалён владельцем или срок действия ссылки истёк');
      }
      if (chat.sharedCanWrite !== true){
        delete chat.sharedId; delete chat.sharedCanWrite;
        saveChatsLocal(); renderChatList();
        if (chat.id === currentId) renderMessages();
      }
      return;
    }
    sharedGone.delete(id);
    applyShared(chat, data);
    saveChatsLocal(); renderChatList();
    if (chat.id === currentId && !generating) renderMessages();
  } catch(e){ logError('refreshShared', e); }
  finally { sharedPollBusy = false; }
}
function afterGeneration(){
  const ids = [...pendingRemote]; pendingRemote.clear();
  ids.forEach(refreshShared);
}
function scheduleSharedPush(chat){
  if (!sb || !currentUser || !isShareId(chat?.sharedId) || chat.sharedCanWrite !== true) return;
  clearTimeout(sharedTimers.get(chat.id));
  sharedTimers.set(chat.id, setTimeout(() => pushShared(chat.id), 500));
}
async function pushShared(chatId){
  const chat = chats.find(c => c.id === chatId);
  if (!sb || !currentUser || !isShareId(chat?.sharedId) || chat.sharedCanWrite !== true) return;
  const shareId = chat.sharedId;
  if (generating) return;
  try {
    const { error } = await sb.rpc('axik_share_put', { p_id: shareId, p_data: sharedPayload(chat) });
    if (error) throw error;
  } catch(e){
    logError('pushShared', e);
    const msg = String(e?.message || e);
    if (/not share owner|auth required|bad id/i.test(msg) || e?.code === '42501'){
      chat.sharedCanWrite = false;
      saveChatsLocal();
    }
    if (!sharedPushWarned.has(chat.id)){
      sharedPushWarned.add(chat.id);
      toast('Не удалось обновить совместный чат: ' + msg);
    }
  }
}
function syncSharedSubscription(){
  const chat = (typeof currentChat === 'function') ? currentChat() : null;
  const id = (sb && chat && isShareId(chat.sharedId)) ? chat.sharedId : null;
  if (id === sharedPollId) return;
  if (sharedPollTimer){ clearInterval(sharedPollTimer); sharedPollTimer = null; }
  sharedPollId = id;
  if (!id) return;
  refreshShared(id);
  sharedPollTimer = setInterval(() => {
    if (document.hidden || generating) return;
    refreshShared(id);
  }, 8000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && sharedPollId && !generating) refreshShared(sharedPollId);
});

async function shareCurrentChat(){
  if (!sb){ toast('Совместные чаты требуют Supabase'); return; }
  const chat = currentChat();
  if (!chat.messages.length){ toast('Чат пуст'); return; }
  if (generating){ toast('Axik ещё отвечает…'); return; }
  if (!currentUser){ toast('Войди в аккаунт, чтобы поделиться чатом'); openAuth(); return; }
  const existing = isShareId(chat.sharedId) && chat.sharedCanWrite === true;
  if (!existing){
    if (chat.sharedId){
      if (!confirm('Текущая ссылка создана не вашим аккаунтом или устарела — она доступна только для чтения. Создать новую ссылку, которой сможете управлять только вы?')) return;
    } else if (!confirm('Ссылку смогут открыть все, у кого она есть, — только для чтения. Изменять чат сможете только вы. Фото и тексты документов не передаются, но ваши сообщения и ответы ИИ (включая ответы по документам) видны. Поделиться?')) return;
  }
  try {
    const id = existing ? chat.sharedId : secretId();
    const { error } = await sb.rpc('axik_share_put', { p_id: id, p_data: sharedPayload(chat) });
    if (error) throw error;
    const wasNew = !existing;
    chat.sharedId = id; chat.sharedCanWrite = true;
    if (wasNew && !String(chat.title || '').startsWith('🌐')) chat.title = '🌐 ' + (chat.title || 'Чат');
    touch(chat); saveChats(); renderChatList(); if (chat.id === currentId) renderMessages();
    updateShareButtons();
    const link = currentShareLink(id);
    if (navigator.share){
      try { await navigator.share({ title: 'Axik — совместный чат', url: link }); return; } catch {}
    }
    copyText(link, wasNew ? 'Ссылка на совместный чат скопирована (доступна только для чтения)' : 'Ссылка скопирована');
  } catch(e){
    logError('shareCurrentChat', e);
    toast('Не удалось поделиться: ' + (e?.message || e));
  }
}
async function revokeShareLink(){
  const chat = currentChat();
  if (!sb || !currentUser){ toast('Войди в аккаунт'); return; }
  if (!isShareId(chat.sharedId)){ toast('У текущего чата нет ссылки'); return; }
  if (chat.sharedCanWrite !== true){ toast('Управлять этой ссылкой может только её владелец'); return; }
  if (!confirm('Отозвать ссылку? Открыть чат по ней больше не получится.')) return;
  try {
    const { error } = await sb.rpc('axik_share_delete', { p_id: chat.sharedId });
    if (error) throw error;
    delete chat.sharedId; delete chat.sharedCanWrite;
    touch(chat); saveChats(); renderChatList(); if (chat.id === currentId) renderMessages();
    updateShareButtons();
    toast('Ссылка отозвана');
  } catch(e){
    logError('revokeShareLink', e);
    toast('Не удалось отозвать ссылку: ' + (e?.message || e));
  }
}
function revokeShareForDeletedChat(chat){
  if (!sb || !currentUser || !isShareId(chat?.sharedId) || chat.sharedCanWrite !== true) return;
  Promise.resolve(sb.rpc('axik_share_delete', { p_id: chat.sharedId })).catch(() => {});
}
function updateShareButtons(){
  const btn = $('revokeShareBtn');
  if (!btn) return;
  const chat = (typeof currentChat === 'function') ? currentChat() : null;
  const show = !!(sb && currentUser && chat && isShareId(chat.sharedId) && chat.sharedCanWrite === true);
  btn.style.display = show ? '' : 'none';
}
function stripShareParam(){
  try {
    const u = new URL(location.href);
    if (u.searchParams.has('share')){
      u.searchParams.delete('share');
      history.replaceState({}, document.title, u.pathname + (u.search || '') + (u.hash || ''));
    }
  } catch {}
}
async function initSharedFromURL(){
  const rawId = new URLSearchParams(location.search).get('share');
  if (!rawId) return;
  stripShareParam();
  const id = String(rawId).trim().toLowerCase();
  if (!isShareId(id)){ toast('Неверная ссылка'); return; }
  if (!sb){ toast('Supabase не подключён'); return; }
  try {
    const payload = await fetchShared(id);
    if (!payload){ toast('Совместный чат не найден или ссылка отозвана'); return; }
    let chat = chats.find(c => c.sharedId === id);
    if (!chat){
      chat = normalizeChat({
        id: 'share:' + id,
        title: str(payload.title, 100) || 'Совместный чат',
        messages: [],
        sharedId: id,
        titleAuto: true
      });
      if (!chat){ toast('Не удалось открыть совместный чат'); return; }
      chats.unshift(chat);
      delete deletedChats[chat.id]; saveJSON(K.deleted, deletedChats);
    }
    applyShared(chat, payload);
    currentId = chat.id;
    saveChatsLocal(); renderChatList(); renderMessages(); updateShareButtons();
    toast(payload._canWrite === true ? 'Открыт ваш совместный чат' : 'Открыт совместный чат (только чтение)');
  } catch(e){
    logError('initSharedFromURL', e);
    toast('Не удалось открыть совместный чат');
  }
}
