/* ============================================================
   ЛОКАЛЬНЫЕ БИБЛИОТЕКИ (vendor/)
   Все сторонние скрипты лежат рядом с приложением и подключены
   в index.html обычными <script src="vendor/...">. Внешние CDN
   при запуске приложения не используются.
   ============================================================ */

/* Загрузка локального скрипта по требованию (например, pdf.js). */
function loadScript(src, timeout = 15000){
  return new Promise((resolve, reject) => {
    if (typeof src !== 'string' || !/^vendor\/[A-Za-z0-9._\/-]+$/.test(src)){
      reject(new Error('Недопустимый путь к локальному скрипту'));
      return;
    }
    const s = document.createElement('script');
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true; s.remove();
      reject(new Error('timeout ' + src));
    }, timeout);
    s.src = src; s.async = true;
    s.onload = () => {
      if (done) return;
      done = true; clearTimeout(timer); resolve();
    };
    s.onerror = () => {
      if (done) return;
      done = true; clearTimeout(timer); s.remove();
      reject(new Error('load error ' + src));
    };
    document.head.appendChild(s);
  });
}

/* marked: отключаем «сырой» HTML из ответов ИИ — он показывается как текст.
   Итоговый HTML всё равно проходит через DOMPurify (см. markdown.js). */
try {
  if (window.marked?.use){
    marked.use({
      gfm: true,
      breaks: true,
      renderer: {
        html(token){
          const text = token && typeof token === 'object' ? token.text : token;
          return escapeHtml(text ?? '');
        }
      }
    });
  }
} catch(e){ console.warn('marked init:', e); }

/* Supabase-клиент создаётся сразу: vendor/supabase.min.js загружен до этого файла. */
try {
  if (window.supabase?.createClient){
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
  }
} catch(e){ console.warn('Supabase init:', e); }

const LIBS_INFO = Object.freeze({
  supabase: !!sb,
  marked: !!window.marked,
  purify: !!(window.DOMPurify && typeof window.DOMPurify.sanitize === 'function'),
  katex: !!window.katex,
  hljs: !!window.hljs
});

let libsPromise = null;
function loadLibs(){
  if (!libsPromise) libsPromise = Promise.resolve(LIBS_INFO);
  return libsPromise;
}
