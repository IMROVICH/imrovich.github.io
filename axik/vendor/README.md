# Локальные библиотеки Axik

Все файлы в этой папке взяты из npm-пакетов и зафиксированы по точным версиям.
Приложение загружает их локально (`vendor/...`), без внешних CDN.

| Файл | Пакет | Версия | Лицензия |
|---|---|---|---|
| `dompurify.min.js` | [dompurify](https://www.npmjs.com/package/dompurify) | 3.5.2 | Apache-2.0 OR MPL-2.0 |
| `marked.umd.js` | [marked](https://www.npmjs.com/package/marked) | 18.4.5 | MIT |
| `highlight.min.js` | [highlight.js](https://www.npmjs.com/package/highlight.js) | 11.13.0 | BSD-3-Clause |
| `katex/` | [katex](https://www.npmjs.com/package/katex) | 0.19.4 | MIT |
| `supabase.min.js` | [@supabase/supabase-js](https://www.npmjs.com/package/@supabase/supabase-js) | 2.121.0 | MIT |
| `pdf.min.js` | [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist) | 6.5.438 (legacy, fake worker) | Apache-2.0 |

`highlight.min.js` и `supabase.min.js` собраны/минифицированы esbuild из `highlight.js/lib/common.js`
и `@supabase/supabase-js/dist/umd/supabase.js` соответственно. `pdf.min.js` — сборка legacy-версии
pdf.js вместе с worker-ом для работы без Web Worker (в том числе с `file://`).

Голосовой движок в `vendor/` не хранится: нейроголос (Microsoft Edge TTS, голоса Дмитрий и Светлана)
работает на серверной Edge Function `supabase/functions/tts`, а запасной голос — встроенный в браузер
(`SpeechSynthesis`). Внешние CDN для озвучки больше не используются.
