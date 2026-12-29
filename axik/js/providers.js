/* ============================================================
   ПРОВАЙДЕР ИИ: только собственный сервер (Supabase Edge Function).
   Все инструкции для ИИ (RULES, стиль, режим «кратко», рамки памяти/веба)
   живут в Edge Function "chat"; клиент отправляет только сообщения
   и данные контекста: memory, web, mode.
   ============================================================ */
function pickModel(lastUserMessage, history, hasImage, hasWeb){
  if (hasImage) return 'gpt-4o';
  if (hasWeb) return 'gpt-4o';
  const text = String(lastUserMessage || '').toLowerCase();
  const len = text.length;
  const complexRe =
    /(код|программ|javascript|typescript|python|java|c\+\+|c#|sql|html|css|react|vue|node|api|функци|алгоритм|класс|объект|реши|уравнен|интеграл|производн|докаж|теорем|задач|анализ|сравн|эссе|сочин|перевед|объясни подробно|пошагово|архитектур|оптимизац|рефактор|debug|ошибк|regex|регулярн|матриц|вероятност|статистик|физик|хими|формул|логарифм|геометр|график|исследуй|аргументируй|стратег|бизнес-план|резюме|диплом|курсов|лекци|конспект|тест|экзамен)/i;
  if (complexRe.test(text)) return 'gpt-4o';
  if (len > 280) return 'gpt-4o';
  if (Array.isArray(history) && history.length > 10) return 'gpt-4o';
  return 'gpt-4o-mini';
}

/* Возраст 13+ подтверждается на сервере (RPC пишет app_metadata),
   а не в доступном пользователю user_metadata. */
async function ensureAgeAccepted(){
  if (!sb || !currentUser) throw new Error('Чтобы Axik отвечал, войди в аккаунт (кнопка 👤 вверху).');
  if (currentUser.app_metadata?.age13 === true) return;
  if (!confirm('Axik отвечает с помощью ИИ и может ошибаться. Тебе уже есть 13 лет?')){
    throw new Error('Сервис доступен только с 13 лет.');
  }
  const { error } = await sb.rpc('axik_accept_age');
  if (error) throw new Error('Не удалось подтвердить возраст: ' + (error.message || 'ошибка'));
  try {
    const { data, error: refreshError } = await sb.auth.refreshSession();
    if (!refreshError && data?.session?.user) currentUser = data.session.user;
  } catch(e){ logError('refreshSession', e); }
}

/* Свой сервер (Supabase Edge Function "chat"): JWT, возраст, лимиты и инструкции для ИИ —
   на сервере. Клиент отправляет только сообщения user/assistant и данные контекста. */
async function serverChat(history, { onChunk, shouldStop, webContext, mode, signal } = {}){
  const { data } = await sb.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error('Сессия истекла — войди в аккаунт заново.');
  const items = (Array.isArray(history) ? history : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant'));
  const messages = items.map((m, i) => ({
    role: m.role,
    content: m.image && i === items.length - 1
      ? [{ type: 'text', text: m.content || 'Опиши изображение.' }, { type: 'image_url', image_url: { url: m.image } }]
      : (m.content || '')
  }));
  const context = {};
  if (Array.isArray(userMemory) && userMemory.length) context.memory = userMemory.slice(0, 30);
  if (webContext) context.web = String(webContext).slice(0, 40000);
  if (mode === 'short') context.mode = 'short';
  const res = await fetch(SUPABASE_URL + '/functions/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token },
    body: JSON.stringify({ messages, context }),
    signal
  });
  if (!res.ok){
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) throw new Error('Сессия истекла — войди в аккаунт заново.');
    if (res.status === 403) throw new Error(j.error || 'Доступ запрещён: подтверди возраст 13+ в аккаунте.');
    if (res.status === 429) throw new Error(j.error || 'Слишком много запросов — подожди немного.');
    throw new Error(j.error || 'HTTP ' + res.status);
  }
  const j = await res.json().catch(() => ({}));
  const full = typeof j.text === 'string' ? j.text.slice(0, 200000) : '';
  if (!full) throw new Error('Пустой ответ сервера. Попробуй «Заново».');
  if (shouldStop?.()) return '';
  onChunk?.(full);
  return full;
}

async function askAI(history, opts = {}){
  await ensureAgeAccepted();
  return await serverChat(history, opts);
}
