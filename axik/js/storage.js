/* ============================================================
   PAGE CACHE (1 час)
   ============================================================ */
function pageCacheList(){
  const raw = loadJSON(K.pageCache, []);
  if (!Array.isArray(raw)) return [];
  const now = Date.now();
  return raw
    .filter(x => x && typeof x === 'object' && safeUrl(x.url) && typeof x.text === 'string' && Number.isFinite(Number(x.ts)) && now - Number(x.ts) < 3600000)
    .slice(0, 20)
    .map(x => ({ url: safeUrl(x.url), ts: Number(x.ts), text: x.text.slice(0, 12000) }));
}
function pageCacheGet(url){
  try {
    if (!safeUrl(url)) return null;
    const hit = pageCacheList().find(x => x.url === url);
    return hit ? hit.text : null;
  } catch { return null; }
}
function pageCacheSet(url, text){
  try {
    if (!safeUrl(url)) return;
    let arr = pageCacheList().filter(x => x.url !== url);
    arr.unshift({ url, ts: Date.now(), text: String(text).slice(0, 12000) });
    saveJSON(K.pageCache, arr.slice(0, 20));
  } catch {}
}

/* ============================================================
   MEMORY
   ============================================================ */
function sanitizeMemory(arr){
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const x of arr){
    if (typeof x !== 'string') continue;
    const f = x.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (f.length < 2) continue;
    if (out.some(y => y.toLowerCase() === f.toLowerCase())) continue;
    out.push(f);
    if (out.length >= 30) break;
  }
  return out;
}
let userMemory = sanitizeMemory(loadJSON(K.memory, []));
let memorySyncTimer = null;
let memoryTableWarned = false;

function saveMemoryLocal(){
  saveJSON(K.memory, sanitizeMemory(userMemory).slice(0, 30));
}
function scheduleMemorySync(){
  if (!sb || !currentUser) return;
  clearTimeout(memorySyncTimer);
  memorySyncTimer = setTimeout(syncMemoryToSupabase, 1000);
}
function saveMemory(){
  saveMemoryLocal();
  scheduleMemorySync();
}
function addMemory(fact){
  const f = String(fact || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!f || f.length < 2) return;
  if (userMemory.some(x => x.toLowerCase() === f.toLowerCase())) return;
  userMemory.unshift(f);
  userMemory = userMemory.slice(0, 30);
  saveMemory();
}
function extractMemoryFromText(text){
  const t = String(text || '').trim();
  if (!t) return;

  const rem = t.match(/^запомни[,\s:]+([\s\S]+)$/i);
  if (rem) addMemory(rem[1].slice(0, 200));

  // только прямые утверждения в начале фразы: «не живу», «2 года опыта» не считаются
  for (const part of t.split(/[.!?;,\n]+/)){
    const c = part.trim().replace(/^(а|и|кстати|привет)\s+/i, '');
    let m;
    if ((m = c.match(/^(?:меня зовут|моё имя|мое имя)\s*[—-]?\s*([A-Za-zА-Яа-яЁё-]{2,30})$/i)))
      addMemory('Пользователя зовут ' + m[1]);
    else if ((m = c.match(/^(?:я\s+)?учусь\s+в\s+(\d{1,2})\s*классе$/i)))
      addMemory('Пользователь учится в ' + m[1] + ' классе');
    else if ((m = c.match(/^мне\s+(\d{1,2})\s*(?:лет|года|год)$/i)))
      addMemory('Пользователю ' + m[1] + ' лет');
    else if ((m = c.match(/^(?:я\s+)?живу\s+в\s+([A-Za-zА-Яа-яЁё\s-]{2,40})$/i)))
      addMemory('Пользователь живёт в ' + m[1].trim());
    else if ((m = c.match(/^(?:я люблю|мне нравится|мне нравятся)\s+(.{2,60})$/i)))
      addMemory('Пользователь любит: ' + m[1].trim());
    else if ((m = c.match(/^я работаю\s+(.{2,60})$/i)))
      addMemory('Пользователь работает: ' + m[1].trim());
  }
}
function showMemory(){
  if (!userMemory.length){ alert('Память пуста.'); return; }
  alert('Память о пользователе:\n\n- ' + userMemory.join('\n- '));
}
function clearMemory(){
  if (!confirm('Очистить память о пользователе?')) return;
  userMemory = [];
  saveJSON(K.memCleared, Date.now());
  saveMemory();
  toast('Память очищена');
}
async function syncMemoryToSupabase(){
  if (!sb || !currentUser) return true;
  try {
    const { error } = await sb.from('axik_memory').upsert({
      user_id: currentUser.id,
      memory: userMemory.slice(0, 30),
      cleared_at: Number(loadJSON(K.memCleared, 0)) || 0,
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
    if (error) throw error;
    return true;
  } catch(e){
    if (!memoryTableWarned){
      memoryTableWarned = true;
      logError('syncMemoryToSupabase', e);
    }
    return false;
  }
}
async function loadRemoteMemory(){
  if (!sb || !currentUser) return;
  try {
    const { data, error } = await sb.from('axik_memory')
      .select('memory, cleared_at').eq('user_id', currentUser.id).maybeSingle();
    if (error) throw error;
    if (!data) { scheduleMemorySync(); return; }
    const localCleared = Number(loadJSON(K.memCleared, 0)) || 0;
    const remoteCleared = Number(data.cleared_at) || 0;
    if (remoteCleared > localCleared){
      userMemory = [];
      saveJSON(K.memCleared, remoteCleared);
    }
    // если очищали здесь позже, старые факты из облака не возвращаем
    if (remoteCleared === localCleared && Array.isArray(data.memory)){
      for (const f of sanitizeMemory(data.memory)){
        if (!userMemory.some(x => x.toLowerCase() === f.toLowerCase())) userMemory.push(f);
      }
    }
    userMemory = sanitizeMemory(userMemory).slice(0, 30);
    saveMemoryLocal();
    scheduleMemorySync();
  } catch(e){
    if (!memoryTableWarned){
      memoryTableWarned = true;
      logError('loadRemoteMemory', e);
    }
  }
}

