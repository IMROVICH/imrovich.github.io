/* ============================================================
   VOICE SYSTEM — нейроголос (Edge TTS через Supabase Edge Function "tts":
   Дмитрий / Светлана) + мгновенный fallback на голос браузера (SpeechSynthesis).
   ============================================================ */
const VOICE_RATE_KEY = 'axik_voice_rate_v1';
const VOICE_NAME_KEY = 'axik_voice_name_v1';       // 'male' | 'female'
const VOICE_CONSENT_KEY = 'axik_voice_consent_v2';
const TTS_FUNCTION = 'tts';
const SPEECH_FIRST_CHUNK = 170;                    // первый кусок короче — звук начинается быстрее
const SPEECH_CHUNK = 320;
const BROWSER_CHUNK = 190;                         // длинные фразы Chrome обрывает, поэтому режем на предложения
const NEURAL_COOLDOWN_MS = 120_000;
const NEURAL_RETRY_MS = 60_000;
const NEURAL_404_RETRY_MS = 300_000;               // если функция не развёрнута — не дёргаем 5 минут
const NEURAL_FETCH_TIMEOUT_MS = 12_000;

const NEURAL_VOICES = {
  male:   { id: 'ru-RU-DmitryNeural',   label: 'Дмитрий' },
  female: { id: 'ru-RU-SvetlanaNeural', label: 'Светлана' }
};

let voiceRate = 1.15;
try {
  const r = parseFloat(localStorage.getItem(VOICE_RATE_KEY));
  if (r >= 0.7 && r <= 1.6) voiceRate = r;
} catch {}

let voiceGender = 'male';
try {
  const g = localStorage.getItem(VOICE_NAME_KEY);
  if (g === 'male' || g === 'female') voiceGender = g;
} catch {}

/* ===== Согласие на нейроголос (текст уходит в Microsoft через сервер приложения) ===== */
function getVoiceConsent(){
  try { return localStorage.getItem(VOICE_CONSENT_KEY) || ''; } catch { return ''; }
}
function hasVoiceConsent(){
  return getVoiceConsent() === '1';
}
let voiceDeclined = getVoiceConsent() === '0';

function ensureVoiceConsent(force){
  if (hasVoiceConsent()){ voiceDeclined = false; return true; }
  if (voiceDeclined && !force) return false;
  const ok = confirm(
    'Для естественного голоса Аксик использует нейроголос Microsoft (Дмитрий или Светлана) ' +
    'через сервер приложения: озвучиваемый текст отправляется в Microsoft.\n\n' +
    'Включить нейроголос? «Отмена» — озвучка голосом браузера (он может быть локальным или сетевым — ' +
    'это зависит от браузера). Включить нейроголос позже можно кнопкой «Прослушать» в настройках.'
  );
  if (!ok){
    voiceDeclined = true;
    try { localStorage.setItem(VOICE_CONSENT_KEY, '0'); } catch {}
    updateVoiceUI();
    return false;
  }
  voiceDeclined = false;
  try { localStorage.setItem(VOICE_CONSENT_KEY, '1'); } catch {}
  updateVoiceUI();
  return true;
}

/* ===== Голоса браузера ===== */
let speechVoices = [];

function isRussianVoice(v){
  const lang = String(v?.lang || '');
  const name = String(v?.name || '');
  return /^ru\b|^ru[-_]/i.test(lang) || /russian|русск/i.test(name + ' ' + lang);
}
const MALE_VOICE_RE = /dmitr|pavel|yuri|yuriy|maxim|nikolay|alexander|artem|kirill|andrey|ivan|sergey|mikhail|igor|vladimir|denis|anton|boris|konstantin|oleg|roman|evgen|nikita|ruslan|male\b|man\b|мужск|мужской/i;
const FEMALE_VOICE_RE = /svetlan|milena|alena|katya|oksana|elena|olga|irina|daria|dariya|natalia|tatiana|maria|anna|polina|yulia|ksenia|female\b|woman\b|женск|женский|google/i;

function isMaleVoice(v){ const n = String(v?.name || ''); return MALE_VOICE_RE.test(n) && !FEMALE_VOICE_RE.test(n); }
function isFemaleVoice(v){ const n = String(v?.name || ''); return FEMALE_VOICE_RE.test(n) && !MALE_VOICE_RE.test(n); }
function isOnlineVoice(v){
  if (!v) return false;
  return v.localService === false || /online|natural|neural|premium|enhanced/i.test(String(v.name || ''));
}

function voiceScore(v, genderPref){
  const name = String(v?.name || '');
  let score = 0;
  if (isOnlineVoice(v)) score += 40;
  if (/natural|neural|premium|enhanced/i.test(name)) score += 10;
  const male = isMaleVoice(v), female = isFemaleVoice(v);
  if (genderPref === 'female'){ if (female) score += 20; else if (male) score += 5; }
  else { if (male) score += 20; else if (female) score += 5; }
  if (/dmitr|svetlan/i.test(name)) score += 4;
  if (v.default) score += 1;
  return score;
}

/* Выбирает лучший русский голос: онлайн-нейроголоса (Edge Natural, Google) > локальные (Павел/Ирина/Милена).
   localOnly — только локальные голоса (запасной вариант, если онлайн-голос браузера не сработал). */
function pickAxikVoice(voices, genderPref = voiceGender, localOnly = false){
  const all = Array.isArray(voices) ? voices : [];
  if (!all.length) return null;
  if (localOnly){
    const local = all.filter(v => v.localService !== false);
    if (!local.length) return null;
    const localRu = local.filter(isRussianVoice);
    const pool = localRu.length ? localRu : local;
    return pool.slice().sort((a, b) => voiceScore(b, genderPref) - voiceScore(a, genderPref))[0] || null;
  }
  const ru = all.filter(isRussianVoice);
  if (!ru.length){
    const local = all.filter(v => v.localService !== false);
    const pool = local.length ? local : all;
    return pool.find(v => v.default) || pool[0] || null;
  }
  return ru.slice().sort((a, b) => voiceScore(b, genderPref) - voiceScore(a, genderPref))[0];
}

function getBrowserVoices(){
  try {
    if (window.speechSynthesis){
      const list = speechSynthesis.getVoices() || [];
      if (list.length) speechVoices = list;
    }
  } catch {}
  return speechVoices;
}

function bestBrowserVoice(localOnly = false){
  return pickAxikVoice(getBrowserVoices(), voiceGender, localOnly);
}

const RU_VOICE_NAMES = [
  [/pavel|павел/i, 'Павел'],
  [/irina|ирина/i, 'Ирина'],
  [/dmitr|дмитр/i, 'Дмитрий'],
  [/svetlan|светлан/i, 'Светлана'],
  [/milena|милена/i, 'Милена'],
  [/yuri|yuriy|юрий/i, 'Юрий'],
  [/alena|алёна|алена/i, 'Алёна'],
  [/katya|катя/i, 'Катя'],
  [/oksana|оксана/i, 'Оксана'],
  [/elena|елена/i, 'Елена'],
  [/olga|ольга/i, 'Ольга']
];

function shortVoiceName(v){
  let n = String(v?.name || '');
  n = n.replace(/^Microsoft\s+/i, '')
       .replace(/\s*-\s*(Russian|Русский).*$/i, '')
       .replace(/\s+Online\s+\(Natural\)/i, ' Online')
       .trim();
  if (!n) return 'голос браузера';
  for (const [re, ru] of RU_VOICE_NAMES){
    if (re.test(n)) return ru + (/online/i.test(n) ? ' (онлайн)' : '');
  }
  return n;
}

function loadSpeechVoices(){
  if (!window.speechSynthesis) return;
  try {
    const list = speechSynthesis.getVoices() || [];
    if (list.length){
      speechVoices = list;
      updateVoiceUI();
    } else {
      speechSynthesis.onvoiceschanged = () => {
        try {
          speechVoices = speechSynthesis.getVoices() || [];
        } catch(e){ logError('voiceschanged', e); }
        updateVoiceUI();
      };
    }
  } catch(e){ logError('loadSpeechVoices', e); }
}

/* ===== Состояние нейроголоса (Edge Function "tts") ===== */
let neuralState = 'unknown';        // 'unknown' | 'checking' | 'ready' | 'unavailable'
let neuralCheckPromise = null;
let neuralNextProbeAt = 0;
let neuralCooldownUntil = 0;
let neuralWarned = false;

function neuralConfigured(){
  return typeof SUPABASE_URL === 'string' && /^https:\/\//i.test(SUPABASE_URL) &&
         typeof SUPABASE_ANON_KEY === 'string' && SUPABASE_ANON_KEY.length > 20;
}

function neuralHeaders(extra){
  return Object.assign({
    apikey: SUPABASE_ANON_KEY,
    Authorization: 'Bearer ' + SUPABASE_ANON_KEY
  }, extra || {});
}

function neuralIsActive(){
  return neuralState === 'ready' && !voiceDeclined && Date.now() >= neuralCooldownUntil;
}

/* Проверяем, развёрнута ли Edge Function "tts": 200 — есть, 404 — нет.
   Вызывается лениво (при первой озвучке / «Прослушать»), а не при загрузке страницы:
   так загрузка не шлёт лишних запросов и не шумит 404 в консоли, пока функция не задеплоена. */
async function probeNeuralVoice(){
  if (!neuralConfigured()){ neuralState = 'unavailable'; return false; }
  if (neuralState === 'ready') return true;
  if (neuralCheckPromise) return neuralCheckPromise;
  if (neuralState === 'unavailable' && Date.now() < neuralNextProbeAt) return false;

  neuralState = 'checking';
  neuralCheckPromise = (async () => {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 6000);
      let res;
      try {
        res = await fetch(`${SUPABASE_URL}/functions/v1/${TTS_FUNCTION}`, {
          method: 'GET',
          headers: neuralHeaders(),
          signal: ac.signal,
          cache: 'no-store'
        });
      } finally { clearTimeout(timer); }
      if (res.ok || res.status === 405){
        neuralState = 'ready';
        neuralNextProbeAt = 0;
      } else if (res.status === 404){
        neuralState = 'unavailable';
        neuralNextProbeAt = Date.now() + NEURAL_404_RETRY_MS;
      } else {
        // 401/403/5xx и т.п. — сервис сейчас недоступен; попробуем позже.
        neuralState = 'unavailable';
        neuralNextProbeAt = Date.now() + NEURAL_RETRY_MS;
      }
    } catch {
      // Нет сети или функция недоступна — молча работаем голосом браузера, повторим позже.
      neuralState = 'unavailable';
      neuralNextProbeAt = Date.now() + NEURAL_RETRY_MS;
    } finally {
      neuralCheckPromise = null;
      updateVoiceUI();
    }
    return neuralState === 'ready';
  })();
  return neuralCheckPromise;
}

function updateVoiceUI(){
  const pick = $('voicePickSelect');
  if (pick && pick.value !== voiceGender) pick.value = voiceGender;
  const sel = $('voiceRateSelect');
  if (sel) sel.value = String(voiceRate);
  const st = $('voiceStatus');
  if (!st) return;
  const nv = NEURAL_VOICES[voiceGender];
  // Пока доступность не проверена (до первой озвучки), показываем нейроголос как ожидаемый.
  const neuralExpected = neuralState === 'ready' || neuralState === 'checking' ||
    (neuralState === 'unknown' && neuralConfigured());
  if (neuralExpected && !voiceDeclined && Date.now() >= neuralCooldownUntil){
    st.textContent = 'Нейроголос · ' + nv.label;
    st.title = 'Онлайн-нейроголос Microsoft ' + nv.id + ' (через сервер приложения)' +
      (neuralState === 'ready' ? '' : ' — проверим при первом озвучивании') +
      (hasVoiceConsent() ? '' : ' — при первом запуске спросим разрешение');
  } else {
    const v = bestBrowserVoice();
    if (v){
      st.textContent = 'Браузер · ' + shortVoiceName(v);
      st.title = v.name + ' (' + v.lang + (isOnlineVoice(v) ? ', онлайн' : ', локальный') + ')';
    } else {
      st.textContent = 'Браузер · голос не найден';
      st.title = 'В браузере не найден русский голос';
    }
  }
}

/* ===== Подготовка текста и нарезка на фразы ===== */
function stripMarkdownForSpeech(md){
  let s = String(md || '');
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/~~~[\s\S]*?~~~/g, ' ');
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, ' ');
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  s = s.replace(/https?:\/\/[^\s)]+/gi, ' ссылка ');
  s = s.replace(/\$\$[\s\S]*?\$\$/g, ' ');
  s = s.replace(/\$[^$\n]+\$/g, ' ');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, ' ');
  s = s.replace(/^\s*[-*+]\s+/gm, '');
  s = s.replace(/^\s*\d+[.)]\s+/gm, '');
  s = s.replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ');
  s = s.replace(/\|/g, ', ');
  s = s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, ' и ')
       .replace(/&lt;/gi, ' ').replace(/&gt;/gi, ' ')
       .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  s = s.replace(/[*_~`#]/g, '');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/[→⇒⟶]/g, ' — ');
  s = s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ');
  s = s.replace(/[\u200B-\u200C\u2060\uFEFF]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function splitLongSpeechPiece(text, limit){
  const out = [];
  let rest = text.trim();
  while (rest.length > limit){
    let cut = rest.lastIndexOf(' ', limit);
    if (cut < Math.floor(limit * 0.5)) cut = limit;
    const head = rest.slice(0, cut).trim();
    if (head) out.push(head);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/* Режем по знакам конца предложения, но не по десятичным дробям (3.14) и сокращениям (т.е.). */
function splitSentences(clean){
  const out = [];
  let start = 0;
  for (let i = 0; i < clean.length; i++){
    const ch = clean[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;
    let j = i + 1;
    while (j < clean.length && /[.!?…]/.test(clean[j])) j++;
    while (j < clean.length && /[»"”')\]]/.test(clean[j])) j++;
    if (j < clean.length && !/\s/.test(clean[j])){ i = j - 1; continue; }
    const piece = clean.slice(start, j).trim();
    if (piece) out.push(piece);
    while (j < clean.length && /\s/.test(clean[j])) j++;
    start = j;
    i = j - 1;
  }
  if (start < clean.length){
    const tail = clean.slice(start).trim();
    if (tail) out.push(tail);
  }
  return out;
}

function splitSpeechText(text, firstMax = SPEECH_FIRST_CHUNK, max = SPEECH_CHUNK){
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const chunks = [];
  let cur = '';
  const limit = () => (chunks.length === 0 ? firstMax : max);
  const flush = () => { if (cur){ chunks.push(cur); cur = ''; } };
  const addUnit = (raw) => {
    let rest = String(raw || '').trim();
    while (rest && rest.length > limit()){
      flush();
      const lim = limit();
      const parts = splitLongSpeechPiece(rest, lim);
      for (let i = 0; i < parts.length - 1; i++) chunks.push(parts[i]);
      rest = parts[parts.length - 1] || '';
    }
    if (!rest) return;
    if (!cur){ cur = rest; return; }
    if (cur.length + 1 + rest.length <= limit()){ cur += ' ' + rest; return; }
    flush();
    cur = rest;
  };
  for (const sentence of splitSentences(clean)) addUnit(sentence);
  flush();
  return chunks;
}

function limitSpeechText(text, maxChars){
  const s = String(text || '');
  if (maxChars <= 0 || s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars);
  const stop = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'), cut.lastIndexOf('…'));
  if (stop > maxChars * 0.5) return cut.slice(0, stop + 1);
  const sp = cut.lastIndexOf(' ');
  return sp > maxChars * 0.5 ? cut.slice(0, sp) : cut;
}

/* ===== Остановка любой озвучки ===== */
let speechSeq = 0;
let currentAudio = null;
let currentPlayResolve = null;
let neuralAbort = null;
let speechWatchdog = null;

function clearSpeechWatchdog(){
  if (speechWatchdog){ clearTimeout(speechWatchdog); speechWatchdog = null; }
}

function stopCurrentAudio(){
  speechSeq++;
  clearSpeechWatchdog();
  if (neuralAbort){ try { neuralAbort.abort(); } catch {} neuralAbort = null; }
  const pr = currentPlayResolve; currentPlayResolve = null;
  if (pr){ try { pr(); } catch {} }
  if (currentAudio){
    try { currentAudio.onended = null; currentAudio.onerror = null; currentAudio.pause(); } catch {}
    currentAudio = null;
  }
  try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch {}
}

/* ===== Голос браузера (SpeechSynthesis) ===== */
function speakBrowserChunks(chunks, { rate, onEnd, onError } = {}, seq){
  if (!chunks || !chunks.length){ onEnd?.(); return; }
  if (!window.speechSynthesis){ onError?.(new Error('SpeechSynthesis недоступен')); return; }
  if (seq === undefined || seq === null) seq = speechSeq;
  try {
    speechSynthesis.cancel();
    const voicesNow = getBrowserVoices();
    const uRate = Math.max(0.5, Math.min(2, typeof rate === 'number' ? rate : voiceRate));

    const startWith = (localOnly, attempt, fromIndex) => {
      if (seq !== speechSeq) return;
      const voice = pickAxikVoice(voicesNow, voiceGender, localOnly);
      let idx = fromIndex || 0;
      const speakNext = () => {
        if (seq !== speechSeq) return;
        if (idx >= chunks.length){ clearSpeechWatchdog(); onEnd?.(); return; }
        const text = chunks[idx];
        const myIdx = idx;
        idx++;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'ru-RU';
        u.rate = uRate;
        u.pitch = 1.0;
        u.volume = 1.0;
        if (voice) u.voice = voice;
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearSpeechWatchdog();
          if (seq !== speechSeq) return;
          speakNext();
        };
        u.onend = finish;
        u.onerror = (e) => {
          if (finished) return;
          finished = true;
          clearSpeechWatchdog();
          const code = e?.error || '';
          if (code === 'canceled' || code === 'interrupted') return;
          if (seq !== speechSeq) return;
          // Онлайн-голос браузера не сработал (нет сети/лимит) — пробуем локальный голос.
          if (attempt === 0 && isOnlineVoice(voice)){
            const local = pickAxikVoice(voicesNow, voiceGender, true);
            if (local && local !== voice){
              console.warn('Axik voice: онлайн-голос браузера не сработал, перехожу на локальный');
              try { speechSynthesis.cancel(); } catch {}
              setTimeout(() => { if (seq === speechSeq) startWith(true, 1, myIdx); }, 40);
              return;
            }
          }
          logError('speech fallback', e);
          onError?.(e);
        };
        // Страховка от зависания Chrome: если onend не пришёл за разумное время, идём дальше.
        clearSpeechWatchdog();
        speechWatchdog = setTimeout(() => {
          if (finished || seq !== speechSeq) return;
          finished = true;
          speechWatchdog = null;
          try { speechSynthesis.cancel(); } catch {}
          console.warn('Axik voice: голос браузера не прислал onend, продолжаю озвучку');
          if (seq === speechSeq) speakNext();
        }, 8000 + Math.round((text.length * 160) / uRate) + (isOnlineVoice(voice) ? 5000 : 0));
        try {
          if (speechSynthesis.paused) speechSynthesis.resume();
          speechSynthesis.speak(u);
        } catch(e){
          finished = true;
          clearSpeechWatchdog();
          logError('speechSynthesis.speak', e);
          onError?.(e);
        }
      };
      speakNext();
    };
    setTimeout(() => { if (seq === speechSeq) startWith(false, 0, 0); }, 30);
  } catch(e){ logError('speakBrowserChunks', e); onError?.(e); }
}

/* Совместимость: озвучить произвольный текст голосом браузера. */
function speakFallback(text, opts = {}){
  const clean = stripMarkdownForSpeech(text);
  const chunks = splitSpeechText(clean, SPEECH_FIRST_CHUNK, BROWSER_CHUNK);
  speakBrowserChunks(chunks, opts, opts.seq);
}

function speakBrowserText(cleanText, maxChars, opts, seq){
  const limited = limitSpeechText(cleanText, maxChars || 0);
  const chunks = splitSpeechText(limited, SPEECH_FIRST_CHUNK, BROWSER_CHUNK);
  speakBrowserChunks(chunks, opts, seq);
}

/* ===== Нейроголос (Edge TTS через Edge Function "tts") ===== */
let neuralRequestSeq = 0;

async function fetchNeuralChunk(text, voiceId, ratePct, signal){
  const door = new AbortController();
  const onAbort = () => { try { door.abort(); } catch {} };
  if (signal){
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => { try { door.abort(); } catch {} }, NEURAL_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/${TTS_FUNCTION}`, {
      method: 'POST',
      headers: neuralHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, voice: voiceId, rate: ratePct }),
      signal: door.signal
    });
    if (!res.ok) throw new Error('tts HTTP ' + res.status);
    const blob = await res.blob();
    if (!blob.size) throw new Error('tts: пустое аудио');
    return URL.createObjectURL(blob);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function playNeuralUrl(url){
  return new Promise((resolve) => {
    let settled = false;
    const audio = new Audio(url);
    const done = (status) => {
      if (settled) return;
      settled = true;
      if (currentAudio === audio){ currentAudio = null; currentPlayResolve = null; }
      try { audio.onended = null; audio.onerror = null; audio.pause(); } catch {}
      resolve(status);
    };
    audio.preload = 'auto';
    try { audio.preservesPitch = true; } catch {}
    currentAudio = audio;
    currentPlayResolve = () => done('stopped');
    audio.onended = () => done('ended');
    audio.onerror = () => done('error');
    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function'){
        p.catch((err) => { logError('neural playback', err); done('error'); });
      }
    } catch(e){ logError('neural playback', e); done('error'); }
  });
}

/* Синтезируем первую фразу, запускаем её и параллельно готовим следующую —
   так речь начинается через ~1–1.5 с и идёт без пауз. */
async function speakNeural(chunks, rate, seq){
  neuralRequestSeq++;
  const myRequest = neuralRequestSeq;
  const ac = new AbortController();
  neuralAbort = ac;
  const voiceId = NEURAL_VOICES[voiceGender].id;
  const r = typeof rate === 'number' ? rate : voiceRate;
  const ratePct = Math.max(-30, Math.min(60, Math.round((r - 1) * 100)));
  const results = new Array(chunks.length);
  const revoke = (res) => {
    if (!res || !res.ok || res.revoked) return;
    res.revoked = true;
    try { URL.revokeObjectURL(res.url); } catch {}
  };
  const launch = (i) => {
    if (i < chunks.length && !results[i]){
      results[i] = fetchNeuralChunk(chunks[i], voiceId, ratePct, ac.signal).then(
        url => ({ ok: true, url, revoked: false }),
        err => ({ ok: false, err })
      );
    }
  };
  try {
    launch(0);
    for (let i = 0; i < chunks.length; i++){
      const res = await results[i];
      if (seq !== speechSeq || myRequest !== neuralRequestSeq){
        revoke(res);
        return { ok: false, stopped: true, nextIndex: i };
      }
      if (!res.ok) return { ok: false, nextIndex: i, error: res.err };
      launch(i + 1);
      const played = await playNeuralUrl(res.url);
      revoke(res);
      if (played === 'stopped' || seq !== speechSeq || myRequest !== neuralRequestSeq){
        return { ok: false, stopped: true, nextIndex: i + 1 };
      }
      if (played === 'error') return { ok: false, nextIndex: i, error: new Error('не удалось воспроизвести аудио') };
    }
    return { ok: true };
  } finally {
    if (neuralAbort === ac) neuralAbort = null;
    try { ac.abort(); } catch {}
    for (let j = 0; j < results.length; j++){
      const p = results[j];
      if (!p) continue;
      p.then(res => { if (res && res.ok) revoke(res); });
    }
  }
}

async function runSpeech(chunks, opts, seq){
  const forceConsent = !!opts.forceConsent;
  if (voiceDeclined && !forceConsent){
    speakBrowserText(chunks.join(' '), opts.maxChars, opts, seq);
    return;
  }

  const available = neuralState === 'ready' ? true : await probeNeuralVoice();
  if (seq !== speechSeq) return;
  if (!available){
    speakBrowserText(chunks.join(' '), opts.maxChars, opts, seq);
    return;
  }

  let allowed = hasVoiceConsent();
  if (!allowed){
    allowed = ensureVoiceConsent(forceConsent);
    if (seq !== speechSeq) return;
  }
  const canNeural = allowed && !voiceDeclined && Date.now() >= neuralCooldownUntil;
  if (!canNeural){
    speakBrowserText(chunks.join(' '), opts.maxChars, opts, seq);
    return;
  }

  updateVoiceUI();
  const res = await speakNeural(chunks, opts.rate, seq);
  if (seq !== speechSeq) return;
  if (res.ok){ opts.onEnd?.(); return; }
  if (res.stopped) return;

  // Нейроголос не сработал (сеть/лимит/сервис) — недоговорённое озвучиваем голосом браузера.
  neuralCooldownUntil = Date.now() + NEURAL_COOLDOWN_MS;
  updateVoiceUI();
  logError('neural voice', res.error || new Error('tts failed'));
  if (!neuralWarned){
    neuralWarned = true;
    toast('Нейроголос временно недоступен — использую голос браузера');
  }
  const rest = limitSpeechText(chunks.slice(res.nextIndex || 0).join(' '), opts.maxChars || 0).trim();
  if (!rest){ opts.onEnd?.(); return; }
  speakBrowserText(rest, opts.maxChars, opts, seq);
}

function speakText(text, opts = {}){
  stopCurrentAudio();
  const seq = speechSeq;
  const clean = limitSpeechText(stripMarkdownForSpeech(text), opts.maxChars || 0);
  const chunks = splitSpeechText(clean, SPEECH_FIRST_CHUNK, SPEECH_CHUNK);
  if (!chunks.length){ opts.onEnd?.(); return; }
  const runOpts = {
    rate: opts.rate,
    maxChars: 0,
    forceConsent: !!opts.forceConsent,
    onEnd: opts.onEnd,
    onError: opts.onError
  };
  runSpeech(chunks, runOpts, seq).catch((e) => {
    if (seq !== speechSeq) return;
    logError('runSpeech', e);
    opts.onError?.(e);
  });
}

function testVoice(){
  loadSpeechVoices();
  speakText('Привет! Я Аксик, твой ИИ-собеседник. Чем могу помочь?', { rate: voiceRate, forceConsent: true });
  updateVoiceUI();
}

/* ===== voice (mic, улучшенный) ===== */
let recognition = null;
let isRecording = false;
let recStopping = false;
let recBaseText = '';
let recFinalText = '';
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function toggleVoice(){
  if (!SR){ alert('Голосовой ввод не поддерживается. Попробуй Chrome или Safari.'); return; }
  if (isRecording){ recStopping = true; try { recognition?.stop(); } catch {} stopVoice(); return; }
  startVoiceInput();
}

function startVoiceInput(){
  if (isRecording) return;
  isRecording = true;
  recStopping = false;
  recBaseText = $('input').value;
  recFinalText = '';
  const btn = $('voiceBtn');
  if (btn){ btn.classList.add('recording'); btn.textContent = '⏹'; btn.title = 'Идёт запись… нажми, чтобы остановить'; }
  const input = $('input');
  if (input) input.placeholder = '🎤 Говорите…';
  startVoiceRecSession();
}

function startVoiceRecSession(){
  try { recognition?.abort(); } catch {}
  recognition = new SR();
  recognition.lang = 'ru-RU';
  recognition.interimResults = true;
  recognition.continuous = true;
  recognition.maxAlternatives = 1;

  recognition.onresult = (e) => {
    let interim = '';
    let finalPart = '';
    for (let i = e.resultIndex; i < e.results.length; i++){
      const r = e.results[i];
      if (r.isFinal) finalPart += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (finalPart) recFinalText += (recFinalText ? ' ' : '') + finalPart;
    const pieces = [];
    if (recBaseText) pieces.push(recBaseText);
    if (recFinalText) pieces.push(recFinalText);
    if (interim) pieces.push(interim);
    $('input').value = pieces.join(' ').replace(/\s+/g, ' ').trimStart();
    autoResize();
  };

  recognition.onerror = (e) => {
    const code = e?.error || 'unknown';
    if (code === 'no-speech' || code === 'aborted') return;
    if (code === 'not-allowed' || code === 'service-not-allowed'){
      alert('Доступ к микрофону запрещён. Разреши микрофон в настройках браузера и перезагрузи страницу.');
      stopVoice();
      return;
    }
    if (code === 'network'){
      toast('Сеть недоступна для распознавания');
      return;
    }
    logError('voice error', e);
  };

  recognition.onend = () => {
    if (!isRecording || recStopping) return;
    setTimeout(() => { if (isRecording && !recStopping) startVoiceRecSession(); }, 250);
  };

  try { recognition.start(); } catch(e){ logError('rec start', e); }
}

function stopVoice(){
  isRecording = false;
  recStopping = true;
  try { recognition?.stop(); } catch {}
  const b = $('voiceBtn');
  if (b){ b.classList.remove('recording'); b.textContent = '🎤'; b.title = 'Голосовой ввод'; }
  const input = $('input');
  if (input) input.placeholder = 'Сообщение…';
}

/* ===== voice call mode ===== */
let callActive = false;
let callRecognition = null;
let callSpeaking = false;
let callAwaiting = false;

function updateCallBtn(){
  const b = $('callBtn');
  if (!b) return;
  b.classList.toggle('recording', callActive);
  b.textContent = callActive ? '⏹' : '📞';
  b.title = callActive ? 'Остановить голосовой режим' : 'Голосовой режим (звонок)';
}
function toggleCall(){
  if (!SR){ alert('Голосовой режим не поддерживается. Попробуй Chrome.'); return; }
  if (callActive) stopCall(); else startCall();
}
function startCall(){
  callActive = true; callAwaiting = false; callSpeaking = false;
  updateCallBtn();
  toast('Голосовой режим включён: говорите');
  startCallRecognition();
}
function stopCall(){
  callActive = false; callAwaiting = false; callSpeaking = false;
  updateCallBtn();
  stopCallRecognition();
  stopCurrentAudio();
  toast('Голосовой режим выключен');
}
function stopCallRecognition(){
  if (callRecognition){
    try {
      callRecognition.onend = null;
      callRecognition.onerror = null;
      callRecognition.onresult = null;
      callRecognition.stop();
    } catch {}
    callRecognition = null;
  }
}
function startCallRecognition(){
  if (!callActive || callSpeaking || callAwaiting || generating) return;
  stopCallRecognition();
  try {
    callRecognition = new SR();
    callRecognition.lang = 'ru-RU';
    callRecognition.interimResults = true;
    callRecognition.continuous = true;
    callRecognition.onresult = (e) => {
      let finalText = '';
      for (let i = e.resultIndex; i < e.results.length; i++){
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
      }
      if (finalText.trim() && !generating){
        callAwaiting = true;
        stopCallRecognition();
        $('input').value = finalText.trim();
        autoResize();
        onSend();
      }
    };
    callRecognition.onerror = () => {
      if (callActive) setTimeout(() => { if (callActive) startCallRecognition(); }, 1500);
    };
    callRecognition.onend = () => {
      if (callActive && !generating && !callSpeaking && !callAwaiting){
        setTimeout(() => { if (callActive) startCallRecognition(); }, 400);
      }
    };
    callRecognition.start();
  } catch(e){ logError('startCallRecognition', e); }
}
function speakAndContinue(text){
  if (!callActive) return;
  const finish = () => {
    callSpeaking = false;
    callAwaiting = false;
    if (callActive) startCallRecognition();
  };
  const hasSomething = stripMarkdownForSpeech(text).length > 0;
  if (!hasSomething){ callAwaiting = false; startCallRecognition(); return; }
  callSpeaking = true;
  speakText(String(text || ''), { rate: voiceRate, maxChars: 3000, onEnd: finish, onError: finish });
}
