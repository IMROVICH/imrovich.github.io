/* ============================================================
   SLASH-КОМАНДЫ
   ============================================================ */
function parseSlashCommand(raw){
  const m = String(raw || '').trim().match(/^\/([a-zа-яё0-9_-]+)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), rest: (m[2] || '').trim() };
}
