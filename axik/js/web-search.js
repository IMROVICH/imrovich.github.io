/* ============================================================
   WEB SEARCH & PAGE READING
   ============================================================ */
/* Веб-поиск по умолчанию выключен и включается только после явного согласия:
   запросы и адреса страниц уходят сторонним сервисам (Wikipedia, DuckDuckGo,
   r.jina.ai, allorigins.win). */
let webSearchEnabled = false;
try {
  webSearchEnabled = localStorage.getItem(K.web) === '1' && localStorage.getItem(K.webConsent) === '1';
} catch {}

function hasWebConsent(){
  try { return localStorage.getItem(K.webConsent) === '1'; } catch { return false; }
}
function ensureWebConsent(){
  if (hasWebConsent()) return true;
  const ok = confirm(
    'Веб-поиск и чтение сайтов отправляют поисковые запросы и адреса страниц ' +
    'сторонним сервисам: Wikipedia, DuckDuckGo, r.jina.ai и allorigins.win.\n\n' +
    'Включить веб-поиск и дать согласие?'
  );
  if (!ok) return false;
  try { localStorage.setItem(K.webConsent, '1'); } catch {}
  return true;
}
function updateWebBtn(){
  const b = $('webBtn');
  if (!b) return;
  b.classList.toggle('active', webSearchEnabled);
  b.title = webSearchEnabled
    ? 'Веб-поиск включён (авто). Нажми, чтобы выключить'
    : 'Веб-поиск выключен. Нажми, чтобы включить';
}
function toggleWebSearch(){
  if (!webSearchEnabled && !ensureWebConsent()){
    webSearchEnabled = false;
    updateWebBtn();
    return;
  }
  webSearchEnabled = !webSearchEnabled;
  try { localStorage.setItem(K.web, webSearchEnabled ? '1' : '0'); } catch {}
  updateWebBtn();
  toast(webSearchEnabled ? 'Веб-поиск включён (авто)' : 'Веб-поиск выключен');
}
function shortHost(u){
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return String(u || '').slice(0, 40); }
}
function extractUrls(text){
  const re = /https?:\/\/[^\s<>"'\)\]]+/gi;
  const out = [];
  for (const raw of (String(text || '').match(re) || [])){
    const u = safeUrl(raw.replace(/[.,;!?]+$/, ''));
    if (u && !out.includes(u)) out.push(u);
    if (out.length >= 4) break;
  }
  return out;
}
function stripWebPrefix(text){
  const raw = String(text || '');
  const m = raw.match(/^\s*(?:\/web|!web|\/search|!search|гугли|загугли|поищи)\s+([\s\S]+)$/i);
  if (m) return { text: m[1].trim(), force: true };
  return { text: raw, force: false };
}
function needsWebSearch(text, force){
  if (force) return true;
  if (!webSearchEnabled) return false;
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (extractUrls(raw).length) return true;
  // только явная просьба найти или вопрос о свежих данных
  const re = /(найди|поищи|погугли|загугли|в интернете|в сети|новост|погод[аеуы]|курс (доллар|евро|валют|рубл|бат|биткоин)|сколько стоит|цен[аыу] на|сейчас в |сегодня|вчера|последн(ие|яя|ий) (новост|верси|матч|событи)|актуальн|расписание|результат матча|официальный сайт)/i;
  return re.test(raw);
}

async function fetchWithTimeout(url, opts = {}, ms = 10000){
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('bad protocol');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(u.href, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...opts,
      signal: ctrl.signal
    });
  } finally { clearTimeout(t); }
}
async function readTextLimited(res, maxBytes = 300000){
  if (!res.body?.getReader){
    const t = await res.text();
    return t.slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = '', total = 0;
  try {
    while (total < maxBytes){
      const { done, value } = await reader.read();
      if (done) break;
      if (value){
        total += value.byteLength;
        out += dec.decode(value, { stream: true });
      }
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  out += dec.decode();
  return out.slice(0, maxBytes);
}
async function readJsonLimited(res, maxBytes = 300000){
  return JSON.parse(await readTextLimited(res, maxBytes));
}
function normalizeSearchResults(arr){
  const out = []; const seen = new Set();
  for (const r of arr){
    if (!r || !r.url) continue;
    let u = String(r.url).trim();
    if (u.startsWith('//')) u = 'https:' + u;
    if (!/^https?:\/\//i.test(u)) continue;
    try {
      const m = u.match(/[?&]uddg=([^&]+)/);
      if (m) u = decodeURIComponent(m[1]);
    } catch {}
    u = safeUrl(u);
    if (!u) continue;
    if (/\.(jpg|jpeg|png|gif|svg|webp|mp4|mp3|zip|exe)(\?|$)/i.test(u)) continue;
    const key = u.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: String(r.title || u).replace(/\s+/g, ' ').trim().slice(0, 140),
      url: u,
      snippet: String(r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 320)
    });
    if (out.length >= 6) break;
  }
  return out;
}

async function searchWikipedia(query){
  const langs = ['ru', 'en']; const out = [];
  await Promise.allSettled(langs.map(async (lang) => {
    const api = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=1&format=json&origin=*&srlimit=3`;
    const res = await fetchWithTimeout(api, {}, 8000);
    if (!res.ok) return;
    const j = await readJsonLimited(res, 200000);
    for (const it of (j?.query?.search || [])){
      out.push({
        title: it.title,
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(it.title).replace(/ /g, '_'))}`,
        snippet: String(it.snippet || '').replace(/<[^>]+>/g, '').trim()
      });
    }
  }));
  return out;
}
async function searchDDGApi(query){
  const res = await fetchWithTimeout('https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1', {}, 8000);
  if (!res.ok) throw new Error('ddg api ' + res.status);
  const j = await readJsonLimited(res, 200000); const out = [];
  if (j.AbstractText && j.AbstractURL) out.push({ title:j.Heading || j.AbstractSource || 'DuckDuckGo', url:j.AbstractURL, snippet:j.AbstractText });
  for (const t of (j.RelatedTopics || [])){
    if (t.FirstURL && t.Text) out.push({ title:t.Text.slice(0,90), url:t.FirstURL, snippet:t.Text });
    else if (Array.isArray(t.Topics)) for (const sub of t.Topics) if (sub.FirstURL && sub.Text) out.push({ title:sub.Text.slice(0,90), url:sub.FirstURL, snippet:sub.Text });
  }
  return out;
}
async function searchDDGViaJina(query){
  const ddg = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
  const res = await fetchWithTimeout('https://r.jina.ai/' + ddg, { headers:{ 'Accept':'text/plain' } }, 11000);
  if (!res.ok) throw new Error('ddg jina ' + res.status);
  const body = await readTextLimited(res, 250000); const out = [];
  const linkRe = /\[([^\]]{2,160})\]\((https?:\/\/[^)\s]+)\)/g; let m;
  while ((m = linkRe.exec(body)) !== null){
    const u = m[2];
    if (/duckduckgo\.com/i.test(u)) continue;
    out.push({ title:m[1], url:u, snippet:'' });
  }
  return out;
}
async function searchDDGProxy(query){
  const ddg = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
  const res = await fetchWithTimeout('https://api.allorigins.win/raw?url=' + encodeURIComponent(ddg), {}, 10000);
  if (!res.ok) throw new Error('ddg proxy ' + res.status);
  const html = await readTextLimited(res, 400000);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  doc.querySelectorAll('.result').forEach(el => {
    const a = el.querySelector('.result__a'); if (!a) return;
    let href = a.getAttribute('href') || '';
    try { const m = href.match(/[?&]uddg=([^&]+)/); if (m) href = decodeURIComponent(m[1]); } catch {}
    if (href.startsWith('//')) href = 'https:' + href;
    if (!/^https?:\/\//i.test(href)) return;
    const sn = el.querySelector('.result__snippet')?.textContent || '';
    out.push({ title:a.textContent.trim(), url:href, snippet:sn.trim() });
  });
  return out;
}
function collectFast(promises, shouldStop, minCount = 3, graceMs = 2500){
  return new Promise((resolve) => {
    let results = []; let pending = promises.length; let finished = false; let graceTimer = null;
    const finish = () => { if (finished) return; finished = true; if (graceTimer) clearTimeout(graceTimer); resolve(normalizeSearchResults(results)); };
    const maybeFinish = () => {
      if (results.length >= minCount) finish();
      else if (results.length > 0 && !graceTimer) graceTimer = setTimeout(finish, graceMs);
      if (pending === 0) finish();
    };
    for (const p of promises){
      Promise.resolve(p).then(arr => {
        if (Array.isArray(arr)) results = results.concat(arr);
        pending--;
        if (shouldStop?.()) finish(); else maybeFinish();
      }).catch(() => { pending--; if (pending === 0) finish(); });
    }
  });
}
async function searchWeb(query, shouldStop){
  const tasks = [searchWikipedia(query), searchDDGApi(query), searchDDGViaJina(query), searchDDGProxy(query)];
  const res = await collectFast(tasks, shouldStop, 3, 2500);
  return res.slice(0, 5);
}

async function readPage(url, shouldStop){
  let cleanUrl = String(url || '').trim();
  if (!cleanUrl) return '';
  if (!/^https?:\/\//i.test(cleanUrl)) cleanUrl = 'https://' + cleanUrl;
  cleanUrl = safeUrl(cleanUrl);
  if (!cleanUrl) return '';

  const cached = pageCacheGet(cleanUrl);
  if (cached) return cached;

  try {
    if (shouldStop?.()) return '';
    const res = await fetchWithTimeout('https://r.jina.ai/' + cleanUrl, { headers:{ 'Accept':'text/plain' } }, 12000);
    if (res.ok){
      let txt = await readTextLimited(res, 300000);
      if (txt && txt.length > 80){
        txt = txt.replace(/!\[[^\]]*\]\([^)]+\)/g, '');
        txt = txt.replace(/\n{3,}/g, '\n\n').trim();
        const out = txt.slice(0, 3200);
        pageCacheSet(cleanUrl, out);
        return out;
      }
    }
  } catch(e){ logError('readPage jina', e); }

  if (shouldStop?.()) return '';

  const viaProxy = async (proxyUrl) => {
    const res = await fetchWithTimeout(proxyUrl, {}, 10000);
    if (!res.ok) throw new Error('proxy ' + res.status);
    const html = await readTextLimited(res, 500000);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,noscript,nav,header,footer,aside,form,iframe,svg').forEach(e => e.remove());
    const t = String(doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    if (t.length < 80) throw new Error('empty proxy text');
    return t.slice(0, 2800);
  };

  try {
    const t = await viaProxy('https://api.allorigins.win/raw?url=' + encodeURIComponent(cleanUrl));
    pageCacheSet(cleanUrl, t);
    return t;
  } catch(e){ logError('readPage allorigins', e); }

  return '';
}

async function gatherWebData(rawQuery, force, shouldStop, onStatus){
  if (force && !ensureWebConsent()){
    return { sources: [], context: '', query: '' };
  }
  if (!hasWebConsent()){
    return { sources: [], context: '', query: '' };
  }
  const urls = extractUrls(rawQuery);
  let query = rawQuery.replace(/https?:\/\/[^\s<>"'\)\]]+/gi, '').trim();
  if (!query && urls.length) query = urls[0];
  const searchQuery = query.length > 220 ? query.slice(0, 220) : query;

  let sources = [];
  if (urls.length){
    onStatus?.(`📄 Читаю указанный сайт: ${shortHost(urls[0])}…`);
    for (let i = 0; i < Math.min(urls.length, 2); i++){
      if (shouldStop?.()) return { sources: [], context: '', query: searchQuery };
      const text = await readPage(urls[i], shouldStop);
      if (text){
        sources.push({
          title: shortHost(urls[i]), url: urls[i],
          snippet: text.slice(0, 200).replace(/\s+/g, ' ') + '…',
          content: text
        });
      }
    }
  }

  if (!urls.length || sources.length === 0){
    if (searchQuery && !shouldStop?.()){
      onStatus?.(`🔎 Ищу в интернете: «${searchQuery.slice(0, 70)}»…`);
      const found = await searchWeb(searchQuery, shouldStop);
      if (shouldStop?.()) return { sources: [], context: '', query: searchQuery };
      const toRead = found.slice(0, 3);
      if (toRead.length){
        onStatus?.(`📄 Читаю ${toRead.length} сайт${toRead.length === 1 ? '' : 'а'}…`);
        const readResults = await Promise.allSettled(toRead.map(async (s) => {
          const text = await readPage(s.url, shouldStop);
          return { ...s, content: text };
        }));
        for (const rr of readResults){
          if (rr.status === 'fulfilled'){
            const v = rr.value;
            if (v.content) sources.push(v); else sources.push({ ...v, content: '' });
          }
        }
        if (!sources.some(s => s.content) && found.length){
          sources = found.slice(0, 4).map(s => ({ ...s, content: s.snippet || '' }));
        }
      } else {
        sources = found.slice(0, 4);
      }
    }
  }

  const dedup = []; const seen = new Set();
  for (const s of sources){
    const k = (s.url || '').replace(/\/+$/, '').toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k); dedup.push(s);
  }
  const finalSources = dedup.slice(0, 4);
  const parts = [];
  for (let i = 0; i < finalSources.length; i++){
    const s = finalSources[i];
    const body = String(s.content || s.snippet || '').trim();
    if (!body) continue;
    parts.push(`--- Источник ${i+1}: ${s.title || shortHost(s.url)} (${s.url}) ---\n${body.slice(0, 2600)}`);
  }
  const context = parts.join('\n\n').slice(0, 9000);
  return {
    sources: finalSources.map(s => ({
      title: s.title || shortHost(s.url), url: s.url,
      snippet: (s.snippet || (s.content || '').slice(0, 180) || '').replace(/\s+/g, ' ').trim()
    })),
    context, query: searchQuery
  };
}

