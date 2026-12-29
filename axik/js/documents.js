/* ============================================================
   DOCUMENTS
   ============================================================ */
let pendingDoc = null;
let pdfLibPromise = null;
const MAX_TEXT_DOC_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_DOC_CHARS = 40000;
const DOC_EXTENSIONS = ['txt', 'md', 'markdown', 'csv', 'json', 'pdf'];

function loadPdfLib(){
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (pdfLibPromise) return pdfLibPromise;
  pdfLibPromise = loadScript('vendor/pdf.min.js', 20000).then(() => {
    if (!window.pdfjsLib) throw new Error('pdf.js не загрузился');
    return window.pdfjsLib;
  }).catch(e => { pdfLibPromise = null; throw e; });
  return pdfLibPromise;
}
function openDocPicker(){
  const el = $('docInput');
  if (el) el.click();
}
function onDocSelected(ev){
  const file = ev.target.files?.[0];
  ev.target.value = '';
  if (file) handleDocFile(file);
}
async function readPdf(file){
  if (file.size > MAX_PDF_BYTES) throw new Error('PDF слишком большой (макс 10 МБ).');
  const pdfjs = await loadPdfLib();
  const buf = await file.arrayBuffer();
  // isEvalSupported:false — запрещаем eval внутри pdf.js (CVE-2024-4367 и подобные)
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    verbosity: 0
  });
  let pdf;
  try {
    pdf = await task.promise;
    let text = '';
    const maxPages = Math.min(pdf.numPages || 0, 25);
    for (let i = 1; i <= maxPages; i++){
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      text += (tc.items || []).map(x => (typeof x.str === 'string' ? x.str : '')).join(' ') + '\n';
      if (text.length > MAX_DOC_CHARS) break;
    }
    return text.trim();
  } finally {
    try { await task.destroy(); } catch {}
  }
}
async function handleDocFile(file){
  const name = str(file.name, 200).replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'документ';
  const ext = (name.split('.').pop() || '').toLowerCase();
  try {
    if (!DOC_EXTENSIONS.includes(ext)){ alert('Неподдерживаемый тип файла.'); return; }
    let text = '';
    if (ext === 'pdf'){
      toast('Читаю PDF…');
      text = await readPdf(file);
    } else {
      if (file.size > MAX_TEXT_DOC_BYTES){
        alert('Текстовый файл слишком большой (макс 2 МБ).');
        return;
      }
      text = await file.text();
    }
    text = String(text || '').replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
    if (!text){ alert('Не удалось извлечь текст из файла.'); return; }
    pendingDoc = { name, text: text.slice(0, MAX_DOC_CHARS) };
    $('docName').textContent = name + ' · ' + Math.round(pendingDoc.text.length / 1024) + ' КБ';
    $('docPreview').classList.add('show');
    toast('Документ прикреплён');
  } catch(e){
    logError('handleDocFile', e);
    alert('Не удалось прочитать файл: ' + (e?.message || e));
  }
}
function clearDoc(){
  pendingDoc = null;
  $('docName').textContent = '';
  $('docPreview').classList.remove('show');
}
