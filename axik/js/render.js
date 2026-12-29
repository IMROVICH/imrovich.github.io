/* ============================================================
   RENDER
   ============================================================ */
function welcomeHTML(){
  const qs = [
    'Найди, какая сейчас погода в Москве',
    'Объясни, как работает фотосинтез, простыми словами',
    'Придумай смешной стих про кота',
    'Реши уравнение: 2x + 5 = 17'
  ];
  return `<div class="welcome">
    <div class="welcome-logo">A</div>
    <h2>Привет, я Axik 👋</h2>
    <p>ИИ-собеседник с веб-поиском, картинками, памятью и документами. Спроси что угодно — найду, прочитаю сайты и отвечу с источниками.</p>
    <div class="suggests">
      ${qs.map(q => `<button type="button" class="suggest" data-action="quick" data-q="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
    </div>
  </div>`;
}

function sourcesHTML(sources){
  if (!Array.isArray(sources) || !sources.length) return '';
  const list = sources.filter(s => s && typeof s === 'object' && safeUrl(s.url)).slice(0, 6);
  if (!list.length) return '';
  return `<details class="sources-box">
    <summary>🌐 Источники (${list.length})</summary>
    <ol class="sources-list">
      ${list.map(s => `<li>
        <a href="${escapeHtml(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer">${escapeHtml(str(s.title, 200) || shortHost(s.url))}</a>
        ${s.snippet ? `<div class="source-snippet">${escapeHtml(str(s.snippet, 200))}</div>` : ''}
      </li>`).join('')}
    </ol>
  </details>`;
}

function messageHTML(m, i, arr){
  if (m.role === 'user'){
    const img = safeImg(m.image);
    return `<div class="msg user">
      <div class="avatar me">Я</div>
      <div class="bubble">
        ${img ? `<img class="msg-img" src="${img}" alt="фото" referrerpolicy="no-referrer">` : ''}
        ${m.docName ? `<div class="doc-chip">📄 ${escapeHtml(str(m.docName, 200))}</div>` : ''}
        ${m.content ? `<div class="user-text">${escapeHtml(m.content)}</div>` : ''}
      </div>
    </div>`;
  }
  if (m.streaming){
    return `<div class="msg assistant">
      <div class="avatar ai">A</div>
      <div class="bubble streaming md-body">
        <div class="search-status"></div>
        <div class="typing"><i></i><i></i><i></i></div>
        <div class="stream-text"></div>
      </div>
    </div>`;
  }
  const isLast = i === arr.length - 1;
  return `<div class="msg assistant">
    <div class="avatar ai">A</div>
    <div class="bubble md-body">
      ${m.content ? renderMarkdown(m.content) : ''}
      ${m.webNote ? `<div class="web-note">${escapeHtml(str(m.webNote, 300))}</div>` : ''}
      ${sourcesHTML(m.sources)}
      <div class="msg-actions">
        <button type="button" class="act-btn" data-action="copy-msg" data-idx="${i}">📋 Копировать</button>
        <button type="button" class="act-btn" data-action="share-msg" data-idx="${i}">📤 Поделиться</button>
        <button type="button" class="act-btn" data-action="report-msg" data-idx="${i}">⚠ Пожаловаться</button>
        <button type="button" class="act-btn" data-action="fork-chat" data-idx="${i}">🌿 Ветка</button>
        ${isLast && !generating ? `<button type="button" class="act-btn" data-action="regenerate">🔄 Заново</button>` : ''}
      </div>
    </div>
  </div>`;
}

function renderMessages(){
  const chat = currentChat();
  const el = $('messages'); if (!el) return;
  el.innerHTML = chat.messages.length
    ? chat.messages.map((m, i, arr) => messageHTML(m, i, arr)).join('')
    : welcomeHTML();
  highlightCode(el);
  scrollBottom();
  syncSharedSubscription();
}
function scrollBottom(){
  const el = $('messages'); if (el) el.scrollTop = el.scrollHeight;
}

function copyMsg(i){
  const m = currentChat().messages[i]; if (!m) return;
  let txt = m.content || '';
  if (Array.isArray(m.sources) && m.sources.length){
    txt += '\n\nИсточники:\n' + m.sources.filter(s => s && safeUrl(s.url)).map((s, n) => `${n+1}. ${s.title || shortHost(s.url)} — ${s.url}`).join('\n');
  }
  copyText(txt, 'Скопировано');
}
async function shareMsg(i){
  const m = currentChat().messages[i]; if (!m) return;
  const text = m.content || '';
  if (navigator.share){
    try { await navigator.share({ title: 'Axik', text }); return; } catch {}
  }
  copyText(text, 'Скопировано для отправки');
}
function forkChat(index){
  if (generating){ toast('Axik ещё отвечает…'); return; }
  const chat = currentChat();
  const msgs = chat.messages.slice(0, index + 1).map(m => ({ ...m, mid: uid() }));
  const nc = {
    id: uid(),
    title: 'Ветка: ' + (chat.title || 'Чат'),
    messages: msgs,
    ts: Date.now(),
    updatedAt: Date.now(),
    titleAuto: true
  };
  chats.unshift(nc);
  currentId = nc.id;
  saveChats(); renderChatList(); renderMessages(); closeSidebar();
  toast('Создана ветка чата');
}
function regenerate(){
  if (generating) return;
  const chat = currentChat();
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant'){
    const old = chat.messages.pop();
    (chat.removed ||= []).push(old.mid);
  }
  if (!chat.messages.length) return;
  touch(chat); saveChats(); renderMessages(); generate();
}
function quick(text){
  if (generating) return;
  const value = str(text, 4000);
  $('input').value = value; autoResize(); onSend();
}

function pushUserMessage(content, image, docName){
  const chat = currentChat();
  touch(chat);
  chat.messages.push({
    mid: uid(), role: 'user', content,
    image: image || null,
    docName: docName || null,
    ts: Date.now()
  });
  if (!chat.title || chat.title === 'Новый чат') chat.title = String(content || 'Чат').slice(0, 48);
  saveChats(); renderChatList(); renderMessages();
  scheduleSharedPush(chat);
}
async function reportMsg(i){
  if (!sb || !currentUser){ toast('Войди в аккаунт, чтобы пожаловаться'); return; }
  const m = currentChat().messages[i];
  if (!m || typeof m.content !== 'string' || !m.content.trim()){ toast('Нет текста для жалобы'); return; }
  if (!confirm('Отправить этот ответ на проверку владельцу сайта?')) return;
  const { error } = await sb.from('axik_reports').insert({ text: m.content.trim().slice(0, 4000) });
  toast(error ? 'Не удалось отправить жалобу' : 'Жалоба отправлена');
}
function pushSimpleAssistant(text){
  const chat = currentChat();
  touch(chat);
  chat.messages.push({ mid: uid(), role: 'assistant', content: text, ts: Date.now() });
  saveChats(); renderMessages(); scheduleSharedPush(chat);
  if (callActive){ callAwaiting = false; speakAndContinue(text); }
}
function pushCommandHelp(){
  const chat = currentChat();
  touch(chat);
  chat.messages.push({ mid: uid(), role: 'user', content: '/help', ts: Date.now() });
  chat.messages.push({
    mid: uid(), role: 'assistant',
    content: '**Команды Axik:**\n\n- `/img описание` — сгенерировать картинку\n- `/web запрос` — принудительный веб-поиск\n- `/short запрос` — короткий ответ\n- `/translate en текст` — перевод\n- `/remember факт` — запомнить о вас\n- `/clear` — очистить текущий чат\n- `/new` — новый чат\n- `/help` — эта справка\n\nКнопка 🌐 включает авто-поиск, 📄 прикрепляет документ, 📞 запускает голосовой режим.',
    ts: Date.now()
  });
  saveChats(); renderChatList(); renderMessages();
  if (callActive){ callAwaiting = false; startCallRecognition(); }
}
