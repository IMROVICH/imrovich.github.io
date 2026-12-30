/* ============================================================
   Axik — чат с ИИ + веб-поиск + команды + память + документы
   Голос: нейроголос (Edge TTS через Supabase Edge Function "tts") + голос браузера
   ============================================================ */
const $ = id => document.getElementById(id);
const K = {
  chats:  'axik_chats_v1',
  current:'axik_current_v1',
  theme:  'axik_theme_v1',
  errors: 'axik_errors_v1',
  web:    'axik_web_v1',
  memory: 'axik_memory_v1',
  pageCache: 'axik_page_cache_v1',
  deleted: 'axik_deleted_v1',
  memCleared: 'axik_memory_cleared_v1',
  owner:  'axik_owner_v1',
  webNotice: 'axik_web_notice_v1',
  webConsent: 'axik_web_consent_v1',
  expStyle: 'axik_exp_style_v1'
};

/* ============================================================
   SUPABASE CONFIG
   (инструкции для ИИ живут только в Edge Function supabase/functions/chat)
   ============================================================ */
const SUPABASE_URL = "https://yjyoijmdaaeaxclqmlcp.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlqeW9pam1kYWFlYXhjbHFtbGNwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4NTkyNTIsImV4cCI6MjExMzQzNTI1Mn0.r-J8PL5D9_Zh7EsjmnMnwgUbqwwE7MK27YC8IdYY6tI";

let sb = null;

