/* ============================================================
   СОСТОЯНИЕ ПРОВАЙДЕРА (серверный ИИ, без сторонних SDK)
   ============================================================ */
function updateProviderUI(){
  const el = $('providerStatus');
  const hs = $('headerStatus');
  if (el) el.textContent = sb ? 'Сервер Axik (Supabase Edge Function)' : 'Supabase не инициализирован';
  if (hs) hs.textContent = 'Отвечает ИИ, он может ошибаться';
}
async function detectAndGate(){
  await loadLibs();
  updateProviderUI();
}
async function ensureReadyForSend(){
  return true;
}
