/* ============================================================
   SUPABASE AUTH + СИНХРОНИЗАЦИЯ
   ============================================================ */
let currentUser = null;
let loadedUserId = null;
let syncTimer = null;
let remoteErrorShown = false;

function currentRedirectUrl(){
  if (!window.location.protocol.startsWith('http')) return undefined;
  return window.location.origin + window.location.pathname;
}
function cleanAuthUrl(){
  try {
    const h = window.location.hash || '', s = window.location.search || '';
    if (h.includes('access_token') || h.includes('error_description') || s.includes('code=') || s.includes('error=')){
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  } catch {}
}
function updateAccountUI(){
  const btn = $('accountBtn');
  if (btn){
    if (currentUser){
      btn.textContent = (currentUser.email || 'A')[0].toUpperCase();
      btn.classList.add('logged'); btn.title = currentUser.email || 'Аккаунт';
    } else {
      btn.textContent = '👤'; btn.classList.remove('logged'); btn.title = 'Войти';
    }
  }
  const status = $('accountStatus'), action = $('authActionBtn');
  if (status) status.textContent = currentUser ? (currentUser.email || 'вы вошли') : '';
  if (action) action.textContent = currentUser ? 'Выйти' : 'Войти';
  updateShareButtons();
}
function scheduleRemoteSync(){
  if (!sb || !currentUser) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncToSupabase(); }, 800);
}
/* объединяем: побеждает более новая версия чата, удалённые не возвращаются */
function mergeRemote(data){
  const rd = (data?.deleted && typeof data.deleted === 'object' && !Array.isArray(data.deleted)) ? data.deleted : {};
  for (const [id, t] of Object.entries(rd).slice(0, 1000)){
    const cid = safeChatId(id);
    const ts = Number(t);
    if (cid && Number.isFinite(ts) && ts > 0) deletedChats[cid] = Math.max(deletedChats[cid] || 0, ts);
  }
  const keys = Object.keys(deletedChats);
  if (keys.length > 500){
    keys.sort((a, b) => deletedChats[a] - deletedChats[b]);
    for (const k of keys.slice(0, keys.length - 500)) delete deletedChats[k];
  }
  const map = new Map();
  const remote = Array.isArray(data?.chats)
    ? data.chats.slice(0, 60).map(normalizeChat).filter(Boolean)
    : [];
  for (const c of [...remote, ...chats]){
    const old = map.get(c.id);
    if (!old || c.updatedAt >= old.updatedAt) map.set(c.id, c);
  }
  const merged = [...map.values()]
    .filter(c => !(deletedChats[c.id] >= c.updatedAt))
    // пустые черновики не копим
    .filter(c => c.messages.length || c.id === currentId)
    .sort((a, b) => (!!b.pinned - !!a.pinned) || (b.updatedAt - a.updatedAt))
    .slice(0, 60);
  chats = merged.length ? merged : [newChatObj()];
  if (!chats.some(c => c.id === currentId)) currentId = chats[0].id;
  saveJSON(K.deleted, deletedChats);
}
let syncPromise = null;
function syncToSupabase(){
  if (!sb || !currentUser) return Promise.resolve(true);
  if (syncPromise) return syncPromise.then(() => syncToSupabase());
  syncPromise = doSync().finally(() => { syncPromise = null; });
  return syncPromise;
}
async function doSync(){
  if (generating){ scheduleRemoteSync(); return false; }
  const userId = currentUser?.id;
  if (!userId) return false;
  try {
    const { data, error } = await sb.from('axik_user_data').select('chats, deleted')
      .eq('user_id', userId).maybeSingle();
    if (error) throw error;
    if (generating || currentUser?.id !== userId || loadedUserId !== userId){ scheduleRemoteSync(); return false; }
    const before = JSON.stringify(chats);
    mergeRemote(data);
    if (JSON.stringify(chats) !== before){ saveChatsLocal(); renderChatList(); renderMessages(); }
    if (currentUser?.id !== userId || loadedUserId !== userId) return false;
    const res = await sb.from('axik_user_data').upsert({
      user_id: userId,
      chats: chats.slice(0, 60),
      deleted: deletedChats,
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
    if (res.error) throw res.error;
    return true;
  } catch(e){
    logError('syncToSupabase', e);
    if (!remoteErrorShown){ remoteErrorShown = true; toast('Supabase: не удалось синхронизировать чаты. Выполни SQL из настроек'); }
    return false;
  }
}

/* Полная очистка персональных данных на устройстве (выход, смена аккаунта, сброс). */
function wipeLocalUserData(){
  clearTimeout(syncTimer); clearTimeout(memorySyncTimer);
  try { for (const t of sharedTimers.values()) clearTimeout(t); sharedTimers.clear(); } catch {}
  try { pendingRemote.clear(); } catch {}
  userMemory = []; deletedChats = {};
  chats = [newChatObj()]; currentId = chats[0].id;
  try {
    [K.chats, K.current, K.memory, K.deleted, K.memCleared, K.owner,
     K.errors, K.pageCache, K.web, K.webNotice].forEach(k => localStorage.removeItem(k));
  } catch {}
  try {
    if (typeof clearAttachment === 'function') clearAttachment();
    if (typeof clearDoc === 'function') clearDoc();
  } catch {}
  try { webSearchEnabled = false; updateWebBtn(); } catch {}
  remoteErrorShown = false;
  if (typeof renderChatList === 'function') renderChatList();
  if (typeof renderMessages === 'function') renderMessages();
}

async function handleSession(session){
  const user = session?.user || null;
  currentUser = user;
  updateAccountUI();
  if (user) cleanAuthUrl();
  if (!user){
    // вышли в другой вкладке или сессия истекла
    if (loadedUserId){
      loadedUserId = null;
      wipeLocalUserData();
      toast('Сессия завершена — локальные данные удалены с устройства');
    }
    return;
  }
  if (user.id === loadedUserId){
    // обновляем объект пользователя (например, после TOKEN_REFRESHED или axik_accept_age)
    currentUser = user;
    updateAccountUI();
    return;
  }
  loadedUserId = user.id;
  const owner = loadJSON(K.owner, null);
  if (owner && owner !== user.id){
    wipeLocalUserData();
  } else if (!owner){
    // первый вход на устройстве: не отправляем гостевые чаты в облако без согласия
    const hasLocal = chats.some(c => Array.isArray(c.messages) && c.messages.length > 0);
    if (hasLocal){
      const upload = confirm('Загрузить текущие локальные чаты в аккаунт?\n\n«ОК» — загрузить.\n«Отмена» — начать в аккаунте с чистого листа (локальные чаты будут удалены с устройства).');
      if (!upload) wipeLocalUserData();
    }
  }
  saveJSON(K.owner, user.id);
  await syncToSupabase();
  await loadRemoteMemory();
}
async function initAuth(){
  if (!sb) return;
  try {
    const { data } = await sb.auth.getSession();
    await handleSession(data?.session);
    sb.auth.onAuthStateChange(async (_event, session) => { await handleSession(session); });
  } catch(e){ logError('initAuth', e); }
}
function openAuth(){
  if (!sb){ toast('Supabase не подключён'); return; }
  clearAuthMessages(); setAuthMode('login');
  $('authModal').classList.add('open');
  setTimeout(() => $('authEmail').focus(), 50);
}
function closeAuth(){ $('authModal').classList.remove('open'); clearAuthMessages(); }
function clearAuthMessages(){
  const err = $('authError'), info = $('authInfo');
  if (err){ err.style.display = 'none'; err.textContent = ''; }
  if (info){ info.style.display = 'none'; info.textContent = ''; }
}
function showAuthError(msg){
  const err = $('authError'), info = $('authInfo');
  if (err){ err.textContent = '! ' + msg; err.style.display = 'block'; }
  if (info) info.style.display = 'none';
}
function showAuthInfo(msg){
  const err = $('authError'), info = $('authInfo');
  if (info){ info.textContent = msg; info.style.display = 'block'; }
  if (err) err.style.display = 'none';
}
let authMode = 'login';
function setAuthMode(mode){
  authMode = mode;
  $('tabLogin').classList.toggle('active', mode === 'login');
  $('tabSignup').classList.toggle('active', mode === 'signup');
  $('authTitle').textContent = mode === 'login' ? 'Вход в Axik' : 'Регистрация в Axik';
  $('authSubmitBtn').textContent = mode === 'login' ? 'Войти' : 'Зарегистрироваться';
  $('authPassword').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('authPassword').placeholder = mode === 'login' ? 'Пароль' : 'Минимум 8 символов';
  clearAuthMessages();
}
async function submitAuth(){
  if (!sb){ showAuthError('Supabase не инициализирован'); return; }
  const email = $('authEmail').value.trim(), password = $('authPassword').value;
  if (!email || !password){ showAuthError('Введите email и пароль'); return; }
  if (password.length > 128){ showAuthError('Слишком длинный пароль'); return; }
  if (authMode === 'signup' && password.length < 8){ showAuthError('Пароль должен быть не меньше 8 символов'); return; }
  const btn = $('authSubmitBtn'), oldText = btn.textContent;
  btn.disabled = true; btn.textContent = 'Подождите…'; clearAuthMessages();
  try {
    if (authMode === 'login'){
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await handleSession(data.session); closeAuth(); toast('Вы вошли');
    } else {
      const redirectTo = currentRedirectUrl();
      const { data, error } = await sb.auth.signUp({
        email, password, options: redirectTo ? { emailRedirectTo: redirectTo } : undefined
      });
      if (error) throw error;
      if (data.session){ await handleSession(data.session); closeAuth(); toast('Аккаунт создан'); }
      else showAuthInfo('Аккаунт создан. Перейди по ссылке из письма. Если ссылка ведёт на localhost:3000 — поправь Site URL и Redirect URLs в Supabase → Authentication → URL Configuration.');
    }
  } catch(e){ showAuthError(e?.message || String(e)); }
  finally { btn.disabled = false; btn.textContent = oldText; }
}
function onAccountClick(){
  if (!sb){ toast('Supabase не подключён'); return; }
  if (currentUser){
    if (confirm('Выйти из аккаунта ' + (currentUser.email || '') + '? Локальные чаты, память и кэш будут удалены с устройства.')) logout();
  } else openAuth();
}
function onAuthAction(){
  if (currentUser){ if (confirm('Выйти из аккаунта? Локальные чаты, память и кэш будут удалены с устройства.')) logout(); }
  else { closeSettings(); openAuth(); }
}
async function logout(){
  if (!sb) return;
  if (generating){ toast('Axik ещё отвечает…'); return; }
  try {
    const okChats = await syncToSupabase();
    const okMemory = await syncMemoryToSupabase();
    if (!(okChats && okMemory) && !confirm('Не всё сохранено в облаке. Выйти и удалить локальные чаты?')) return;
    await sb.auth.signOut();
    await handleSession(null);
    toast('Вы вышли из аккаунта');
  } catch(e){ logError('logout', e); toast('Не удалось выйти'); }
}
