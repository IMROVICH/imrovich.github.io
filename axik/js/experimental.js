/* ============================================================
   ЭКСПЕРИМЕНТАЛЬНЫЕ НАСТРОЙКИ: стиль сайта в духе DeepSeek
   Ключ axik_exp_style_v1 (совпадает с K.expStyle): '1' — включён.
   Стили лежат в css/experimental.css и активны при <html data-style="deepseek">.
   Файл подключается в <head>, чтобы применить тему до первой отрисовки.
   ============================================================ */
const EXP_STYLE_KEY = 'axik_exp_style_v1';

(function applyEarlyExperimentalStyle(){
  try {
    if (localStorage.getItem(EXP_STYLE_KEY) === '1') {
      document.documentElement.setAttribute('data-style', 'deepseek');
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', '#ffffff');
    }
  } catch {}
})();

function isExperimentalStyleOn(){
  return document.documentElement.getAttribute('data-style') === 'deepseek';
}

function applyExperimentalStyle(on){
  on = !!on;
  const root = document.documentElement;
  if (on) root.setAttribute('data-style', 'deepseek');
  else root.removeAttribute('data-style');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', on ? '#ffffff' : '#000000');
  const cb = $('expStyleToggle');
  if (cb) cb.checked = on;
}

function setExperimentalStyle(on){
  on = !!on;
  try { localStorage.setItem(EXP_STYLE_KEY, on ? '1' : '0'); } catch {}
  applyExperimentalStyle(on);
  if (typeof toast === 'function'){
    toast(on ? 'Включён экспериментальный стиль DeepSeek' : 'Возвращён обычный стиль Axik');
  }
}

function initExperimental(){
  applyExperimentalStyle(isExperimentalStyleOn());
  const cb = $('expStyleToggle');
  if (cb && !cb.dataset.bound){
    cb.dataset.bound = '1';
    cb.addEventListener('change', () => setExperimentalStyle(cb.checked));
  }
}
