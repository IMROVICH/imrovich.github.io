/* ============================================================
   INIT
   ============================================================ */
(function init(){
  initExperimental();
  initPWA();
  updateWebBtn();
  updateCallBtn();
  initSettingsUI();

  /* Делегированные обработчики вместо inline-строк с id/индексами. */
  document.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-action]') : null;
    if (!btn) return;
    const action = btn.getAttribute('data-action') || '';
    const id = btn.getAttribute('data-id') || '';
    const idxRaw = btn.getAttribute('data-idx');
    const idx = idxRaw === null ? NaN : Number(idxRaw);
    switch (action){
      case 'quick': quick(btn.getAttribute('data-q') || ''); break;
      case 'copy-msg': if (Number.isInteger(idx)) copyMsg(idx); break;
      case 'share-msg': if (Number.isInteger(idx)) shareMsg(idx); break;
      case 'report-msg': if (Number.isInteger(idx)) reportMsg(idx); break;
      case 'fork-chat': if (Number.isInteger(idx)) forkChat(idx); break;
      case 'regenerate': regenerate(); break;
      case 'select-chat': selectChat(id); break;
      case 'toggle-pin': togglePin(id); break;
      case 'rename-chat': renameChat(id); break;
      case 'delete-chat': deleteChat(id); break;
    }
  });

  $('voiceRateSelect')?.addEventListener('change', (e) => {
    voiceRate = parseFloat(e.target.value) || 1.15;
    try { localStorage.setItem(VOICE_RATE_KEY, String(voiceRate)); } catch {}
    toast('Скорость голоса: ' + voiceRate + '×');
  });

  $('voicePickSelect')?.addEventListener('change', (e) => {
    voiceGender = e.target.value === 'female' ? 'female' : 'male';
    try { localStorage.setItem(VOICE_NAME_KEY, voiceGender); } catch {}
    updateVoiceUI();
    toast('Голос Аксика: ' + (voiceGender === 'female' ? 'женский' : 'мужской'));
  });

  loadSpeechVoices();
  if (!speechVoices.length){
    document.addEventListener('pointerdown', function once(){
      loadSpeechVoices();
      updateVoiceUI();
      document.removeEventListener('pointerdown', once);
    }, { once: true });
  }

  const ta = $('input');
  ta.addEventListener('input', autoResize);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing){
      e.preventDefault();
      if (!generating) onSend();
    }
  });
  $('authPassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter'){ e.preventDefault(); submitAuth(); }
  });
  $('authEmail')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter'){ e.preventDefault(); submitAuth(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape'){
      if ($('settingsModal').classList.contains('open')) closeSettings();
      else if ($('authModal').classList.contains('open')) closeAuth();
      else if (generating) stopGeneration();
      else if ($('sidebar').classList.contains('open')) closeSidebar();
    }
  });

  renderChatList();
  renderMessages();
  updateComposer();
  updateAccountUI();
  updateProviderUI();

  detectAndGate().then(async () => {
    await initAuth();
    await initSharedFromURL();
  });
})();
