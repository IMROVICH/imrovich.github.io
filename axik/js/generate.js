/* ============================================================
   GENERATE
   ============================================================ */
let abortCtrl = null;
function stopGeneration(){
  abortFlag = true;
  abortCtrl?.abort();
}
async function generate(){
  const chat = currentChat();
  const chatId = chat.id;
  generating = true; abortFlag = false;
  abortCtrl = new AbortController();
  const signal = abortCtrl.signal;
  updateComposer();

  const lastUser = chat.messages[chat.messages.length - 1];
  const cleanUserText = lastUser?.content || '';
  const forceWeb = !!lastUser?.forceWeb;
  const doWeb = !!(cleanUserText || extractUrls(cleanUserText).length) &&
                needsWebSearch(cleanUserText, forceWeb) && !abortFlag;

  // документ остаётся в контексте и для следующих вопросов
  let docContext = '';
  const docMsg = [...chat.messages].reverse().find(m => m.role === 'user' && m.docText);
  if (docMsg){
    docContext = `Документ пользователя "${docMsg.docName || 'файл'}":\n${String(docMsg.docText).slice(0, 25000)}`;
  }

  const model = pickModel(cleanUserText, chat.messages, !!lastUser?.image, doWeb || !!docContext);

  const assistant = {
    mid: uid(), role: 'assistant', content: '', ts: Date.now(), model, streaming: true,
    sources: [], webNote: ''
  };
  chat.messages.push(assistant);
  saveChats(); renderMessages();

  const bubble = document.querySelector('#messages .msg.assistant:last-child .bubble');
  const streamText = bubble?.querySelector('.stream-text');
  const typing = bubble?.querySelector('.typing');
  const statusEl = bubble?.querySelector('.search-status');

  const setStatus = (msg) => {
    if (!statusEl) return;
    if (!msg){ statusEl.classList.remove('show'); statusEl.textContent = ''; return; }
    statusEl.textContent = msg;
    statusEl.classList.add('show');
  };

  let webContext = '';
  let webSources = [];

  try {
    if (docContext) setStatus('📄 Учитываю прикреплённый документ…');

    if (doWeb){
      setStatus('🌐 Подготавливаю веб-поиск…');
      const web = await gatherWebData(cleanUserText, forceWeb, () => abortFlag, setStatus);
      if (abortFlag){
        assistant.content = '_Остановлено._';
        delete assistant.streaming;
        touch(chat); saveChats(); generating = false; abortFlag = false;
        updateComposer(); renderMessages(); scheduleSharedPush(chat); afterGeneration();
        if (callActive){ callAwaiting = false; speakAndContinue(assistant.content); }
        return;
      }
      webContext = web.context || '';
      webSources = web.sources || [];
      assistant.sources = webSources;

      if (webSources.length){
        setStatus(`🌐 Найдено источников: ${webSources.length}. Формирую ответ…`);
      } else {
        assistant.webNote = 'Поиск в интернете не дал результатов (сеть/лимиты) — отвечаю из знаний модели.';
        setStatus('🌐 Поиск не дал результатов — отвечаю из знаний модели…');
      }
    }

    const combinedContext = [docContext, webContext].filter(Boolean).join('\n\n');
    const mode = lastUser?.cmd === 'short' ? 'short' : '';

    if (typing && (combinedContext || !doWeb)) typing.style.display = '';

    const onChunk = (full) => {
      if (currentChat().id !== chatId) return;
      if (typing && full) typing.style.display = 'none';
      if (statusEl && full) setStatus('');
      assistant.content = full;
      if (streamText) streamText.innerHTML = renderMarkdown(full);
      scrollBottom();
    };

    const allBeforeAssistant = chat.messages.slice(0, -1).slice(-20);
    const history = allBeforeAssistant.map((m, idx) => {
      if (m.role === 'user'){
        let content = m.content || '';
        if (m.docName) content += (content ? ' ' : '') + `[приложен файл: ${m.docName}]`;
        const isLast = idx === allBeforeAssistant.length - 1;
        return { role: 'user', content, image: isLast ? (m.image || null) : null };
      }
      return { role: 'assistant', content: m.content || '' };
    });

    const full = await askAI(history, {
      model,
      onChunk,
      shouldStop: () => abortFlag,
      webContext: combinedContext,
      mode,
      signal,
      onStatus: setStatus
    });

    assistant.content = (full || assistant.content || '').trim();
    delete assistant.streaming;
    if (!assistant.content){
      assistant.content = abortFlag ? '_Остановлено._' : '⚠ Пустой ответ модели.';
    }
  } catch(e){
    delete assistant.streaming;
    if (signal.aborted){
      assistant.content = assistant.content || '_Остановлено._';
    } else {
      logError('generate', e);
      assistant.content = '⚠ Ошибка: ' + (e?.message || e);
      assistant.error = true;
    }
  }

  touch(chat);
  saveChats();
  generating = false; abortFlag = false;
  updateComposer(); renderMessages();
  scheduleSharedPush(chat);
  afterGeneration();

  if (callActive){
    callAwaiting = false;
    speakAndContinue(assistant.content);
  }
}

