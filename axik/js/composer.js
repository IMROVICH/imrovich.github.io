/* ============================================================
   COMPOSER
   ============================================================ */
let generating = false;
let abortFlag = false;
let pendingImage = null;

function autoResize(){
  const ta = $('input'); if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
}
function updateComposer(){
  const btn = $('sendBtn'); if (!btn) return;
  if (generating){ btn.textContent = '■'; btn.classList.add('stop'); btn.title = 'Остановить'; }
  else { btn.textContent = '➤'; btn.classList.remove('stop'); btn.title = 'Отправить'; }
}

let lastImageAt = 0;
function generateImage(){
  pushSimpleAssistant('Создание картинок пока выключено.');
}

let sending = false;
async function onSend(){
  if (generating){ stopGeneration(); return; }
  if (sending) return;
  sending = true;
  try { await sendCurrentInput(); } finally { sending = false; }
}
async function sendCurrentInput(){

  await loadLibs();
  const ok = await ensureReadyForSend();
  if (!ok){
    if (callActive){ callAwaiting = false; startCallRecognition(); }
    return;
  }
  if (callActive){ try { speechSynthesis.cancel(); } catch {} stopCurrentAudio(); callSpeaking = false; stopCallRecognition(); }

  const input = $('input');
  const raw = input.value.trim();
  if (!raw && !pendingImage && !pendingDoc){
    if (callActive){ callAwaiting = false; startCallRecognition(); }
    return;
  }

  let rawText = raw;
  let forceWeb = false;
  let cmd = '';

  const cmdObj = parseSlashCommand(raw);
  const known = ['new','clear','help','remember','img','web','short','translate'];
  if (cmdObj && known.includes(cmdObj.cmd)){
    if (cmdObj.cmd === 'new'){
      input.value = ''; autoResize();
      if (callActive){ callAwaiting = false; startCallRecognition(); }
      newChat(); return;
    }
    if (cmdObj.cmd === 'clear'){
      const c = currentChat();
      (c.removed ||= []).push(...c.messages.map(m => m.mid));
      c.messages = []; touch(c);
      saveChats(); renderMessages(); scheduleSharedPush(c);
      input.value = ''; autoResize(); toast('Чат очищен');
      if (callActive){ callAwaiting = false; startCallRecognition(); }
      return;
    }
    if (cmdObj.cmd === 'help'){
      input.value = ''; autoResize();
      pushCommandHelp();
      return;
    }
    if (cmdObj.cmd === 'remember'){
      input.value = ''; autoResize();
      if (cmdObj.rest){
        addMemory(cmdObj.rest);
        pushUserMessage('/remember ' + cmdObj.rest, null, null);
        pushSimpleAssistant('Запомнил: ' + cmdObj.rest);
      } else {
        pushSimpleAssistant('Напиши так: `/remember меня зовут ...`');
      }
      return;
    }
    if (cmdObj.cmd === 'img'){
      const prompt = cmdObj.rest || 'красивая абстракция';
      input.value = ''; autoResize(); clearAttachment(); clearDoc();
      pushUserMessage('/img ' + prompt, null, null);
      generateImage(prompt);
      return;
    }
    if (cmdObj.cmd === 'web'){
      forceWeb = true;
      rawText = cmdObj.rest;
    } else if (cmdObj.cmd === 'short'){
      cmd = 'short';
      rawText = cmdObj.rest;
    } else if (cmdObj.cmd === 'translate'){
      const m = cmdObj.rest.match(/^(\S+)\s+([\s\S]+)$/);
      if (m){
        cmd = 'translate';
        rawText = `Переведи на ${m[1]}: ${m[2]}`;
      } else {
        rawText = raw;
      }
    }
  } else {
    const sp = stripWebPrefix(raw);
    rawText = sp.text;
    forceWeb = sp.force;
  }

  const text = rawText || (pendingDoc ? 'Проанализируй документ.' : '');
  if (!text && !pendingImage && !pendingDoc){
    if (callActive){ callAwaiting = false; startCallRecognition(); }
    return;
  }

  const chat = currentChat();
  const userMsg = {
    mid: uid(),
    role: 'user',
    content: text,
    image: pendingImage || null,
    docName: pendingDoc?.name || null,
    docText: pendingDoc?.text || null,
    ts: Date.now(),
    cmd: cmd || undefined,
    forceWeb: forceWeb || undefined
  };
  chat.messages.push(userMsg);
  if (!chat.title || chat.title === 'Новый чат') chat.title = (text || 'Фото').slice(0, 48);
  touch(chat);

  if (/^запомни[,\s:]/i.test(text)) extractMemoryFromText(text);

  input.value = ''; autoResize(); clearAttachment(); clearDoc();
  saveChats(); renderChatList(); renderMessages();
  scheduleSharedPush(chat);
  generate();
}

function openPhotoPicker(){
  const el = $('photoInput');
  if (el) el.click();
}
function onPhotoSelected(ev){
  const file = ev.target.files?.[0]; ev.target.value = '';
  if (file) handleFile(file);
}
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
function handleFile(file){
  if (!file || !IMAGE_TYPES.includes(file.type)) return;
  if (file.size > 8 * 1024 * 1024){ alert('Файл слишком большой (макс 8 МБ).'); return; }
  const src = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    if (!img.width || !img.height || img.width * img.height > 40000000){
      URL.revokeObjectURL(src);
      alert('Слишком большое изображение (макс 40 Мп).');
      return;
    }
    // уменьшаем, чтобы фото не забивали память браузера
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.width * k));
    cv.height = Math.max(1, Math.round(img.height * k));
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(src);
    pendingImage = cv.toDataURL('image/jpeg', 0.82);
    $('attachImg').src = pendingImage;
    $('attachPreview').classList.add('show');
  };
  img.onerror = () => { URL.revokeObjectURL(src); alert('Не удалось прочитать картинку.'); };
  img.src = src;
}
function clearAttachment(){
  pendingImage = null; $('attachImg').src = ''; $('attachPreview').classList.remove('show');
}
document.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items; if (!items) return;
  for (const it of items){
    if (it.type && IMAGE_TYPES.includes(it.type)){
      const f = it.getAsFile();
      if (f){ e.preventDefault(); handleFile(f); break; }
    }
  }
});

