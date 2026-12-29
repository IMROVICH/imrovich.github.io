/* ===== utils ===== */
function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function secretId(){
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
function escapeHtml(s){
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function loadJSON(key, def){
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? def; } catch { return def; }
}
function saveJSON(key, val){
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { return false; }
}
function lsGet(key){ try { return localStorage.getItem(key); } catch { return null; } }

/* ===== проверка недоверенных данных (URL, база, импорт) ===== */
function safeId(v){ return typeof v === 'string' && /^[a-z0-9]{6,80}$/i.test(v) ? v : ''; }
function safeChatId(v){
  if (typeof v !== 'string') return '';
  if (/^share:[a-f0-9]{32}$/.test(v)) return v;
  return safeId(v);
}
function safeMessageId(v){ return typeof v === 'string' && /^[A-Za-z0-9_-]{6,80}$/.test(v) ? v : ''; }
function isShareId(v){ return typeof v === 'string' && /^[a-f0-9]{32}$/.test(v); }
function safeImg(v){
  return typeof v === 'string' && v.length <= 4000000 &&
    /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+\/=]+$/i.test(v) ? v : '';
}
function isPrivateHost(host){
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') ||
      h.endsWith('.internal') || h.endsWith('.home.arpa')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)){
    const p = h.split('.').map(Number);
    if (p.some(n => n < 0 || n > 255)) return true;
    return p[0] === 0 || p[0] === 10 || p[0] === 127 ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168);
  }
  if (h.includes(':')) return /^(::1?|0*:0*:0*:0*:0*:0*:0*:0*|f[cd][0-9a-f]{0,2}:|fe80:)/i.test(h);
  return !h.includes('.');
}
function safeUrl(v){
  if (typeof v !== 'string' || v.length > 2000) return '';
  try {
    const u = new URL(v.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    if (isPrivateHost(u.hostname)) return '';
    return u.href;
  } catch { return ''; }
}
function str(v, max){ return typeof v === 'string' ? v.slice(0, max) : ''; }
function safeTs(v, fallback){
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 9999999999999) : fallback;
}

function normalizeMessage(m){
  if (!m || typeof m !== 'object' || (m.role !== 'user' && m.role !== 'assistant')) return null;
  const ts = safeTs(m.ts, Date.now());
  const out = {
    // у старых сообщений нет mid: делаем постоянный, чтобы не было дублей
    mid: safeMessageId(m.mid) || ('m' + ts + m.role[0]),
    role: m.role,
    content: str(m.content, 100000),
    ts
  };
  if (safeImg(m.image)) out.image = m.image;
  if (typeof m.docName === 'string' && m.docName) out.docName = m.docName.slice(0, 200);
  if (typeof m.docText === 'string' && m.docText) out.docText = m.docText.slice(0, 40000);
  for (const k of ['cmd','webNote','model']) if (typeof m[k] === 'string') out[k] = m[k].slice(0, 300);
  for (const k of ['forceWeb','error']) if (m[k] === true) out[k] = true;
  if (Array.isArray(m.sources)){
    out.sources = m.sources.filter(x => x && typeof x === 'object' && safeUrl(x.url)).slice(0, 6)
      .map(x => ({ url: safeUrl(x.url), title: str(x.title, 200), snippet: str(x.snippet, 400) }));
  }
  return out;
}
function normalizeChat(c){
  if (!c || typeof c !== 'object' || !safeChatId(c.id) || !Array.isArray(c.messages)) return null;
  const messages = c.messages.slice(-200).map(normalizeMessage).filter(Boolean);
  const ts = safeTs(c.ts, Date.now());
  const out = {
    id: safeChatId(c.id),
    title: str(c.title, 120) || 'Чат',
    messages,
    ts,
    updatedAt: safeTs(c.updatedAt, ts)
  };
  if (c.titleAuto === true) out.titleAuto = true;
  if (c.pinned === true) out.pinned = true;
  if (isShareId(c.sharedId)) out.sharedId = c.sharedId;
  if (c.sharedCanWrite === true) out.sharedCanWrite = true;
  if (Array.isArray(c.removed)) out.removed = c.removed.map(safeMessageId).filter(Boolean).slice(-200);
  return out;
}
function logError(where, err){
  try {
    const raw = loadJSON(K.errors, []);
    const arr = Array.isArray(raw) ? raw.filter(x => x && typeof x === 'object' && Number.isFinite(Number(x.ts))) : [];
    arr.unshift({
      ts: Date.now(),
      where: String(where || 'error').slice(0, 60),
      message: String(err?.message || err || '').slice(0, 400)
    });
    saveJSON(K.errors, arr.slice(0, 20));
  } catch {}
  console.warn(`[${where}]`, err);
}
function showErrorLog(){
  const raw = loadJSON(K.errors, []);
  const arr = Array.isArray(raw) ? raw.filter(x => x && typeof x === 'object' && Number.isFinite(Number(x.ts))) : [];
  if (!arr.length){ alert('Лог ошибок пуст.'); return; }
  alert(arr.slice(0, 20).map(e => new Date(Number(e.ts)).toLocaleString() + ' · ' + String(e.where || '').slice(0, 60) + '\n' + String(e.message || '').slice(0, 400)).join('\n\n'));
}
function clearErrorLog(){ try { localStorage.removeItem(K.errors); } catch {} alert('Лог очищен.'); }

let toastTimer = null;
function toast(msg){
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}
function copyText(text, okMsg){
  if (navigator.clipboard?.writeText){
    navigator.clipboard.writeText(text).then(() => toast(okMsg || 'Скопировано'))
      .catch(() => toast('Не удалось скопировать'));
  } else {
    toast('Не удалось скопировать');
  }
}
