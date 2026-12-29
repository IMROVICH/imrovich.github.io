/* ============================================================
   VOICE SYSTEM — vits-web (Piper, голос Дмитрий), клиентский
   ============================================================ */
const VOICE_RATE_KEY = 'axik_voice_rate_v1';
const VOICE_CONSENT_KEY = 'axik_voice_consent_v1';
const VITS_MODULE_URL = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/+esm';
let piperDeclined = false;

/* Загрузка vits-web и голосовых моделей идёт с внешних CDN (jsDelivr, cdnjs, HuggingFace),
   поэтому только после явного согласия. Иначе используется браузерный голос. */
function ensureVoiceConsent(){
  try { if (localStorage.getItem(VOICE_CONSENT_KEY) === '1') return true; } catch {}
  if (piperDeclined) return false;
  const ok = confirm(
    'Для голоса Дмитрий (Piper) приложение загрузит модуль vits-web с cdn.jsdelivr.net, ' +
    'а модели и runtime — с cdnjs.cloudflare.com и HuggingFace, и передаст туда озвучиваемый текст.\n\n' +
    'Включить голос Piper? «Отмена» — использовать браузерный голос без внешних загрузок.'
  );
  if (!ok){ piperDeclined = true; return false; }
  try { localStorage.setItem(VOICE_CONSENT_KEY, '1'); } catch {}
  return true;
}
let voiceRate = 1.15;
try {
  const r = parseFloat(localStorage.getItem(VOICE_RATE_KEY));
  if (r >= 0.7 && r <= 1.6) voiceRate = r;
} catch {}

let speechVoices = [];
let selectedVoice = null;
let piperModule = null;
let piperLoadedVoice = false;
let piperLoadError = false;
let piperLoadingPromise = null;
let currentAudio = null;
let piperWarned = false;
const PIPER_VOICE = 'ru_RU-dmitri-medium';

function stopCurrentAudio(){
  if (currentAudio){
    try { currentAudio.pause(); currentAudio.src = ''; } catch {}
    currentAudio = null;
  }
  try { speechSynthesis.cancel(); } catch {}
}

function pickAxikVoice(voices){
  if (!voices || !voices.length) return null;
  const isRu = v => /^ru\b|russian|русск/i.test((v.lang || '') + ' ' + (v.name || ''));
  const ruVoices = voices.filter(isRu);
  const MALE = /dmitr|pavel|yuri|maxim|nikolay|alexander|artem|kirill|andrey|ivan|sergey|mikhail|igor|vladimir|denis|anton|boris|konstantin|oleg|roman|evgen|nikita|ruslan|male\b|man\b|мужск|мужской/i;
  const FEMALE = /milena|alena|katya|oksana|elena|olga|irina|svetlana|natalia|tatiana|maria|anna|daria|polina|yulia|ksenia|female\b|woman\b|женск|женский/i;
  const isMale = v => MALE.test(v.name || '') && !FEMALE.test(v.name || '');
  let v = ruVoices.find(isMale);
  if (v) return v;
  v = ruVoices.find(x => !FEMALE.test(x.name || ''));
  if (v) return v;
  return ruVoices[0] || voices.find(x => x.default) || voices[0];
}

function loadSpeechVoices(){
  if (!window.speechSynthesis) return;
  try {
    speechVoices = speechSynthesis.getVoices() || [];
    if (speechVoices.length){
      selectedVoice = pickAxikVoice(speechVoices);
      updateVoiceUI();
    } else {
      speechSynthesis.onvoiceschanged = () => {
        speechVoices = speechSynthesis.getVoices() || [];
        selectedVoice = pickAxikVoice(speechVoices);
        updateVoiceUI();
      };
    }
  } catch(e){ logError('loadSpeechVoices', e); }
}

function updateVoiceUI(){
  const st = $('voiceStatus');
  if (st){
    if (piperModule){
      st.textContent = 'vits-web · Дмитрий (ru_RU-dmitri-medium)';
    } else if (piperLoadError){
      st.textContent = 'vits-web не загрузился · браузерный fallback';
    } else {
      st.textContent = 'vits-web · Дмитрий (после согласия, при первом озвучивании)';
    }
  }
  const sel = $('voiceRateSelect');
  if (sel) sel.value = String(voiceRate);
}

async function loadPiper(){
  if (piperModule) return piperModule;
  if (piperLoadError) return null;
  if (piperLoadingPromise) return piperLoadingPromise;

  piperLoadingPromise = (async () => {
    try {
      const m = await import(/* webpackIgnore: true */ VITS_MODULE_URL);
      if (!m || typeof m.predict !== 'function') throw new Error('vits-web: predict не найден');
      piperModule = m;
      updateVoiceUI();
      return m;
    } catch(e){
      logError('vits-web import', e);
      piperLoadError = true;
      updateVoiceUI();
      return null;
    } finally {
      piperLoadingPromise = null;
    }
  })();

  return piperLoadingPromise;
}

function speakFallback(text, { rate, onEnd, onError } = {}){
  if (!window.speechSynthesis){ onEnd?.(); return; }
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ru-RU';
    u.rate = typeof rate === 'number' ? rate : voiceRate;
    u.pitch = 1.0; u.volume = 1.0;
    if (!speechVoices.length) loadSpeechVoices();
    const voice = selectedVoice || pickAxikVoice(speechSynthesis.getVoices() || []);
    if (voice) u.voice = voice;
    u.onend = () => onEnd?.();
    u.onerror = (e) => { logError('speech fallback', e); onError?.(); };
    speechSynthesis.speak(u);
  } catch(e){ logError('speakFallback', e); onError?.(); }
}

async function speakPiper(text, { rate, onEnd, onError } = {}){
  try {
    const p = await loadPiper();
    if (!p) throw new Error('vits-web не загрузился');

    if (!piperLoadedVoice){
      toast('Загружаю голос Дмитрий (~60 МБ, один раз)…');
    }

    let blob;
    try {
      blob = await p.predict({
        text: text.slice(0, 1000),
        voiceId: PIPER_VOICE
      });
    } catch(predictErr){
      if (/NotReadableError/i.test(String(predictErr))){
        logError('speakPiper retry', predictErr);
        await new Promise(r => setTimeout(r, 800));
        blob = await p.predict({
          text: text.slice(0, 1000),
          voiceId: PIPER_VOICE
        });
      } else {
        throw predictErr;
      }
    }

    if (!blob) throw new Error('vits-web: пустой результат');
    piperLoadedVoice = true;

    stopCurrentAudio();
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    try {
      audio.preservesPitch = true;
      audio.mozPreservesPitch = true;
      audio.webkitPreservesPitch = true;
    } catch {}
    audio.playbackRate = Math.max(0.8, Math.min(1.6, typeof rate === 'number' ? rate : voiceRate));
    currentAudio = audio;
    audio.onended = () => {
      if (currentAudio === audio) currentAudio = null;
      try { URL.revokeObjectURL(url); } catch {}
      onEnd?.();
    };
    audio.onerror = (e) => {
      if (currentAudio === audio) currentAudio = null;
      try { URL.revokeObjectURL(url); } catch {}
      logError('piper playback', e);
      onError?.(e);
    };
    await audio.play();
    return true;
  } catch(e){
    logError('speakPiper', e);
    if (!piperWarned){
      piperWarned = true;
      toast('Piper недоступен: ' + (e?.message || e) + ' — использую браузерный голос');
    }
    return false;
  }
}

function speakText(text, { rate, onEnd, onError } = {}){
  if (!text){ onEnd?.(); return; }
  if (!ensureVoiceConsent()){
    speakFallback(text, { rate, onEnd, onError });
    return;
  }
  speakPiper(text, { rate, onEnd, onError }).then(ok => {
    if (!ok) speakFallback(text, { rate, onEnd, onError });
  });
}

function testVoice(){
  if (!speechVoices.length) loadSpeechVoices();
  speakText('Привет! Я Аксик, твой ИИ-собеседник. Чем могу помочь?', { rate: voiceRate });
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
  try { speechSynthesis.cancel(); } catch {}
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
function stripMarkdownForSpeech(md){
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#>`~]/g, '')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function speakAndContinue(text){
  if (!callActive) return;
  const clean = stripMarkdownForSpeech(text).slice(0, 600);
  if (!clean){ callAwaiting = false; startCallRecognition(); return; }
  callSpeaking = true;
  speakText(clean, {
    rate: voiceRate,
    onEnd: () => {
      callSpeaking = false;
      callAwaiting = false;
      if (callActive) startCallRecognition();
    },
    onError: () => {
      callSpeaking = false;
      callAwaiting = false;
      if (callActive) startCallRecognition();
    }
  });
}

