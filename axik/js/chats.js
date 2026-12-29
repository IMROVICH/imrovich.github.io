/* ============================================================
   STATE
   ============================================================ */
function newChatObj(){ return { id: uid(), title: 'Новый чат', messages: [], ts: Date.now(), updatedAt: Date.now() }; }

let chats = loadJSON(K.chats, []);
if (!Array.isArray(chats)) chats = [];
chats = chats.slice(0, 60).map(normalizeChat).filter(Boolean);
let deletedChats = (() => {
  const raw = loadJSON(K.deleted, {});
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, t] of Object.entries(raw).slice(0, 500)){
    const cid = safeChatId(id);
    const ts = Number(t);
    if (cid && Number.isFinite(ts) && ts > 0) out[cid] = ts;
  }
  return out;
})();
let currentId = safeChatId(lsGet(K.current) || '');
if (!chats.length){ chats = [newChatObj()]; currentId = chats[0].id; }
if (!chats.some(c => c.id === currentId)) currentId = chats[0].id;

function currentChat(){ return chats.find(c => c.id === currentId) || chats[0]; }
function touch(chat){ if (chat) chat.updatedAt = chat.ts = Date.now(); }
let quotaWarned = false;
function saveChatsLocal(){
  try { localStorage.setItem(K.current, currentId); } catch {}
  if (saveJSON(K.chats, chats.slice(0, 60))) return;
  // место кончилось: в локальной копии убираем старые фото и тексты документов
  const slim = chats.slice(0, 60).map(c => ({ ...c, messages: c.messages.map(m => ({ ...m })) }));
  const heavy = slim.flatMap(c => c.messages).filter(m => m.image || m.docText).sort((a, b) => a.ts - b.ts);
  let ok = false;
  for (const m of heavy){
    delete m.image; delete m.docText;
    if ((ok = saveJSON(K.chats, slim))) break;
  }
  if (!quotaWarned){
    quotaWarned = true;
    toast(ok ? 'Память браузера заполнена: старые вложения не сохранены' : 'Память браузера заполнена: чаты не сохраняются');
  }
}
function saveChats(){
  saveChatsLocal();
  scheduleRemoteSync();
}

/* ============================================================
   SIDEBAR
   ============================================================ */
function openSidebar(){ $('sidebar').classList.add('open'); $('overlay').classList.add('open'); }
function closeSidebar(){ $('sidebar').classList.remove('open'); $('overlay').classList.remove('open'); }

function renderChatList(){
  const el = $('chatList'); if (!el) return;
  const q = ($('chatSearch')?.value || '').trim().toLowerCase();
  const list = chats
    .filter(c => !q || (c.title || '').toLowerCase().includes(q) ||
                 c.messages.some(m => (m.content || '').toLowerCase().includes(q)))
    .sort((a, b) => !!b.pinned - !!a.pinned);
  el.innerHTML = list.map(c => {
    const id = escapeHtml(c.id);
    return `
    <div class="chat-item ${c.id === currentId ? 'active' : ''}" data-action="select-chat" data-id="${id}">
      <span class="chat-item-title">${c.pinned ? '📌 ' : ''}${escapeHtml(c.title || 'Чат')}</span>
      <button type="button" class="chat-item-rm ${c.pinned ? 'on' : ''}" data-action="toggle-pin" data-id="${id}" title="${c.pinned ? 'Открепить' : 'Закрепить'}">📌</button>
      <button type="button" class="chat-item-rm" data-action="rename-chat" data-id="${id}" title="Переименовать">✎</button>
      <button type="button" class="chat-item-rm" data-action="delete-chat" data-id="${id}" title="Удалить">×</button>
    </div>`;
  }).join('') || '<div class="chat-item">Ничего не найдено</div>';
}
function togglePin(id){
  const c = chats.find(x => x.id === id); if (!c) return;
  c.pinned = !c.pinned; c.updatedAt = Date.now();
  saveChats(); renderChatList();
}
function renameChat(id){
  const c = chats.find(x => x.id === id); if (!c) return;
  const name = (prompt('Название чата', c.title || '') || '').trim();
  if (!name) return;
  c.title = name.slice(0, 120); c.titleAuto = true; c.updatedAt = Date.now();
  saveChats(); renderChatList(); scheduleSharedPush(c);
}
function selectChat(id){
  if (generating){ toast('Axik ещё отвечает…'); return; }
  if (!chats.some(c => c.id === id)) return;
  if (id === currentId){ closeSidebar(); return; }
  currentId = id; saveChats(); renderChatList(); renderMessages(); closeSidebar();
}
function deleteChat(id){
  if (generating){ toast('Axik ещё отвечает…'); return; }
  const removedChat = chats.find(c => c.id === id);
  chats = chats.filter(c => c.id !== id);
  const cid = safeChatId(id);
  if (cid){
    deletedChats[cid] = Date.now();
    const keys = Object.keys(deletedChats);
    if (keys.length > 500){
      keys.sort((a, b) => deletedChats[a] - deletedChats[b]);
      for (const k of keys.slice(0, keys.length - 500)) delete deletedChats[k];
    }
    saveJSON(K.deleted, deletedChats);
  }
  if (removedChat) revokeShareForDeletedChat(removedChat);
  if (!chats.length) chats = [newChatObj()];
  if (!chats.some(c => c.id === currentId)) currentId = chats[0].id;
  saveChats(); renderChatList(); renderMessages();
}
function newChat(){
  if (generating){ toast('Axik ещё отвечает…'); return; }
  const c = newChatObj();
  chats.unshift(c); currentId = c.id;
  saveChats(); renderChatList(); renderMessages(); closeSidebar();
  $('input').focus();
}
