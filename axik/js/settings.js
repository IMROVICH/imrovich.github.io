/* ============================================================
   SETTINGS
   ============================================================ */
function openSettings(){ initSettingsUI(); $('settingsModal').classList.add('open'); }
function closeSettings(){ $('settingsModal').classList.remove('open'); }

function initSettingsUI(){
  if (typeof initExperimental === 'function') initExperimental();
  updateAccountUI(); updateProviderUI(); updateWebBtn(); updateVoiceUI(); updateShareButtons();
  const row = $('pwaRow');
  if (row) row.style.display = deferredInstallPrompt ? 'flex' : 'none';
}
async function resetAll(){
  const logged = !!(sb && currentUser);
  const msg = logged
    ? 'Удалить все чаты, настройки, память и логи на этом устройстве, а также облачные данные аккаунта (чаты, память, совместные ссылки, жалобы)?'
    : 'Удалить все чаты, настройки, память и логи на этом устройстве?';
  if (!confirm(msg)) return;
  clearTimeout(syncTimer); clearTimeout(memorySyncTimer);
  let remoteFailed = '';
  if (logged){
    try {
      const { error } = await sb.rpc('axik_delete_my_data');
      if (error) throw error;
    } catch(e){
      remoteFailed = e?.message || String(e);
      logError('resetAll remote', e);
    }
  }
  try { if (sb) await sb.auth.signOut(); } catch {}
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('axik_') || (k.startsWith('sb-') && k.includes('-auth-token'))) drop.push(k);
    }
    drop.forEach(k => localStorage.removeItem(k));
  } catch {}
  currentUser = null; loadedUserId = null;
  if (remoteFailed) alert('Не удалось удалить облачные данные: ' + remoteFailed + '\nЛокальные данные будут очищены.');
  location.reload();
}
function exportData(){
  const data = {
    version: 2,
    exportedAt: new Date().toISOString(),
    chats,
    settings: {
      web: webSearchEnabled ? '1' : '0',
      memory: userMemory,
      voiceRate: String(voiceRate),
      voice: voiceGender,
      expStyle: isExperimentalStyleOn() ? '1' : '0'
    }
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `axik-chats-${Date.now()}.json`;
  document.body.appendChild(a); a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 100);
}
function importData(){
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'application/json,.json';
  input.onchange = (ev) => {
    const file = ev.target.files?.[0]; if (!file) return;
    if (file.size > 2 * 1024 * 1024){ alert('Файл импорта слишком большой (макс 2 МБ).'); return; }
    if (!/\.json$/i.test(file.name || '')){ alert('Выберите JSON-файл.'); return; }
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const data = JSON.parse(String(fr.result || ''));
        if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.chats)){
          throw new Error('Некорректный файл');
        }
        const imported = data.chats.slice(0, 60).map(normalizeChat).filter(Boolean);
        if (!imported.length) throw new Error('В файле нет корректных чатов');
        if (!confirm(`Импортировать ${imported.length} чат(ов)?`)) return;
        const map = new Map(chats.map(c => [c.id, c]));
        for (const c of imported){
          if (map.has(c.id)) continue;
          delete deletedChats[c.id];
          c.updatedAt = Date.now();
          map.set(c.id, c);
        }
        saveJSON(K.deleted, deletedChats);
        chats = [...map.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 60);
        if (!chats.length) chats = [newChatObj()];
        if (!chats.some(c => c.id === currentId)) currentId = chats[0].id;
        saveChats(); renderChatList(); renderMessages();
        const st = (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) ? data.settings : {};
        if (st.web === '1' || st.web === '0'){
          const wantWeb = st.web === '1';
          webSearchEnabled = wantWeb ? ensureWebConsent() : false;
          try { localStorage.setItem(K.web, webSearchEnabled ? '1' : '0'); } catch {}
          updateWebBtn();
        }
        if (Array.isArray(st.memory)){
          for (const f of sanitizeMemory(st.memory)) addMemory(f);
        }
        if (st.voiceRate !== undefined && st.voiceRate !== null && st.voiceRate !== ''){
          const r = parseFloat(st.voiceRate);
          if (Number.isFinite(r) && r >= 0.7 && r <= 1.6){
            voiceRate = r;
            try { localStorage.setItem(VOICE_RATE_KEY, String(voiceRate)); } catch {}
            updateVoiceUI();
          }
        }
        if (st.voice === 'male' || st.voice === 'female'){
          voiceGender = st.voice;
          try { localStorage.setItem(VOICE_NAME_KEY, voiceGender); } catch {}
          updateVoiceUI();
        }
        if (st.expStyle === '1' || st.expStyle === '0'){
          setExperimentalStyle(st.expStyle === '1');
        }
        alert('Импорт завершён!');
      } catch(e){ alert('Ошибка импорта: ' + (e?.message || e)); }
    };
    fr.onerror = () => alert('Не удалось прочитать файл.');
    fr.readAsText(file);
  };
  input.click();
}
