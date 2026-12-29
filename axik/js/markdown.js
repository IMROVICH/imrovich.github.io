/* ============================================================
   MARKDOWN + KATEX + HIGHLIGHT
   ============================================================ */
function katexHtml(tex, displayMode){
  const clean = String(tex ?? '').trim();
  if (!clean) return '';
  if (window.katex && typeof katex.renderToString === 'function'){
    try {
      // trust:false запрещает \href, \htmlClass, \htmlStyle и т.п.
      return katex.renderToString(clean, {
        displayMode: !!displayMode, throwOnError: false, strict: 'ignore', trust: false
      });
    } catch (e) { logError('katex', e); }
  }
  const d = displayMode ? '$$' : '\\(';
  const e2 = displayMode ? '$$' : '\\)';
  return `<span class="math-fallback">${escapeHtml(d + clean + e2)}</span>`;
}

/* Настройки DOMPurify для недоверенного HTML (ответы ИИ, импорт, совместные чаты).
   - только HTML-профиль: без SVG/MathML из недоверенного текста;
   - id/name/style запрещены: защита от DOM clobbering и CSS-инъекций;
   - data-/aria-атрибуты и неизвестные протоколы выключены. */
const PURIFY_OPTS = Object.freeze({
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup',
    'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal',
    'style', 'link', 'meta', 'base', 'title', 'video', 'audio', 'source',
    'track', 'canvas', 'dialog', 'template', 'slot', 'map', 'area',
    'math', 'svg'
  ],
  FORBID_ATTR: [
    'id', 'name', 'style', 'srcdoc', 'action', 'formaction', 'method',
    'ping', 'background', 'poster', 'srcset', 'sizes', 'http-equiv',
    'autofocus', 'contenteditable', 'tabindex', 'slot', 'is', 'xmlns',
    'xlink:href'
  ],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  SANITIZE_DOM: true,
  KEEP_CONTENT: true
});

function hardenLink(a){
  const href = safeUrl(a.getAttribute('href') || '');
  if (!href){
    // небезопасная или относительная ссылка: оставляем только текст
    const frag = document.createDocumentFragment();
    while (a.firstChild) frag.appendChild(a.firstChild);
    a.replaceWith(frag);
    return;
  }
  a.setAttribute('href', href);
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noopener noreferrer nofollow');
  a.setAttribute('referrerpolicy', 'no-referrer');
}

/* Подставляем HTML формул KaTeX после санитайзера: это доверенный вывод
   katex.renderToString с trust:false, поэтому его inline-стили сохраняются. */
function insertMath(root, mathStore){
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()){
    if (/AXIKMATH\d+X/.test(walker.currentNode.nodeValue || '')) nodes.push(walker.currentNode);
  }
  for (const node of nodes){
    const text = node.nodeValue || '';
    const frag = document.createDocumentFragment();
    const re = /AXIKMATH(\d+)X/g;
    let last = 0, m;
    while ((m = re.exec(text)) !== null){
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mathHtml = mathStore[Number(m[1])];
      if (mathHtml){
        const tpl = document.createElement('template');
        tpl.innerHTML = mathHtml;
        frag.appendChild(tpl.content);
      }
      last = re.lastIndex;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
}

function renderMarkdown(md, opts = {}){
  if (!md) return '';
  // без санитайзера HTML из ответа показывать нельзя
  if (!window.DOMPurify || typeof window.DOMPurify.sanitize !== 'function'){
    return escapeHtml(md).replace(/\n/g, '<br>');
  }
  let text = String(md);
  const codeStore = [];
  const mathStore = [];

  text = text.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const i = codeStore.length; codeStore.push({ inline:false, lang, code }); return `AXIKCODEBLOCK${i}X`;
  });
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    const i = codeStore.length; codeStore.push({ inline:true, code }); return `AXIKINLINECODE${i}X`;
  });

  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_m, tex) => {
    const i = mathStore.length; mathStore.push(katexHtml(tex, true)); return `AXIKMATH${i}X`;
  });
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_m, tex) => {
    const i = mathStore.length; mathStore.push(katexHtml(tex, true)); return `AXIKMATH${i}X`;
  });
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_m, tex) => {
    const i = mathStore.length; mathStore.push(katexHtml(tex, false)); return `AXIKMATH${i}X`;
  });
  text = text.replace(/(^|[^\\$])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g, (_m, pre, tex) => {
    const i = mathStore.length; mathStore.push(katexHtml(tex, false)); return `${pre}AXIKMATH${i}X`;
  });

  let html;
  if (window.marked && typeof marked.parse === 'function'){
    try { html = marked.parse(text); }
    catch (e) { logError('marked', e); html = escapeHtml(text).replace(/\n/g, '<br>'); }
  } else {
    html = escapeHtml(text).replace(/\n/g, '<br>');
  }
  html = html.replace(/AXIKCODEBLOCK(\d+)X/g, (_m, i) => {
    const item = codeStore[Number(i)]; if (!item) return '';
    const lang = String(item.lang || '').replace(/[^a-zA-Z0-9_+-]/g, '');
    const langAttr = lang ? ` class="language-${lang}"` : '';
    return `<pre><code${langAttr}>${escapeHtml(item.code.replace(/\n$/, ''))}</code></pre>`;
  });
  html = html.replace(/AXIKINLINECODE(\d+)X/g, (_m, i) => {
    const item = codeStore[Number(i)]; if (!item) return '';
    return `<code>${escapeHtml(item.code)}</code>`;
  });

  // чистим уже готовый HTML, после всех подстановок кода
  const clean = DOMPurify.sanitize(html, PURIFY_OPTS);
  const box = document.createElement('template');
  box.innerHTML = clean;

  box.content.querySelectorAll('a').forEach(hardenLink);

  // Картинки из ответов ИИ не загружаем автоматически (внешний URL уносил бы
  // данные/раскрывал факт открытия чата третьей стороне): показываем ссылкой.
  box.content.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || '';
    const alt = img.getAttribute('alt') || 'картинка';
    const url = safeUrl(src);
    const a = document.createElement('a');
    if (url){
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow';
      a.referrerPolicy = 'no-referrer';
    }
    a.textContent = '🖼 ' + alt;
    img.replaceWith(a);
  });

  insertMath(box.content, mathStore);
  return box.innerHTML;
}

function highlightCode(root){
  if (!root || !window.hljs) return;
  root.querySelectorAll('pre code').forEach(el => {
    if (el.dataset.hljs === '1') return;
    try { hljs.highlightElement(el); el.dataset.hljs = '1'; } catch {}
  });
}
