/* ============================================================
   Axik Edge Function "tts" — нейроголос для озвучки ответов.
   Проксирует Microsoft Edge TTS (нейроголоса Дмитрий / Светлана)
   через npm-пакет @andresaya/edge-tts. Ключи не нужны.
   Деплой:  supabase functions deploy tts
   Client:  POST { text, voice?, rate? } -> audio/mpeg (MP3 24 кГц, 96 кбит/с).
            GET -> 200 { ok: true } — лёгкая проверка доступности (без синтеза).
   Безопасность и лимиты:
   - только два русских голоса из белого списка;
   - текст 1..1000 символов, тело запроса до 8 КБ;
   - простой лимит по IP (in-memory, на изолят) и кэш повторных фраз;
   - секретов нет; сервисный ключ не используется.
   Если функция не развёрнута или сервис недоступен, клиент
   автоматически переходит на голос браузера (SpeechSynthesis).
   ============================================================ */
import { EdgeTTS } from "npm:@andresaya/edge-tts@1.9.2";

const ALLOWED_VOICES = new Set([
  "ru-RU-DmitryNeural",
  "ru-RU-SvetlanaNeural",
]);
const OUTPUT_FORMAT = "audio-24khz-96kbitrate-mono-mp3";
const MAX_TEXT_CHARS = 1000;
const MAX_BODY_BYTES = 8_000;
const MIN_RATE_PCT = -30;
const MAX_RATE_PCT = 60;
const RATE_LIMIT_PER_MIN = 60;
const RATE_LIMIT_PER_HOUR = 500;
const CACHE_MAX_ENTRIES = 40;
const CACHE_TTL_MS = 10 * 60_000;
const SYNTH_TIMEOUT_MS = 15_000;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "X-Content-Type-Options": "nosniff",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

/* ===== Лимит по IP (на время жизни изолята) ===== */
type Bucket = { minute: number[]; hour: number[] };
const buckets = new Map<string, Bucket>();

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  const first = fwd.split(",")[0]?.trim();
  return first || req.headers.get("x-real-ip") || req.headers.get("cf-connecting-ip") || "unknown";
}

function rateLimitOk(ip: string): { ok: boolean; retryAfter?: number } {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b) {
    b = { minute: [], hour: [] };
    buckets.set(ip, b);
  }
  b.minute = b.minute.filter((t) => now - t < 60_000);
  b.hour = b.hour.filter((t) => now - t < 3_600_000);
  if (b.minute.length >= RATE_LIMIT_PER_MIN) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((60_000 - (now - b.minute[0])) / 1000)) };
  }
  if (b.hour.length >= RATE_LIMIT_PER_HOUR) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((3_600_000 - (now - b.hour[0])) / 1000)) };
  }
  b.minute.push(now);
  b.hour.push(now);
  if (buckets.size > 2000) {
    for (const [key, val] of buckets) {
      if (!val.minute.length && !val.hour.length) buckets.delete(key);
    }
    if (buckets.size > 4000) buckets.clear();
  }
  return { ok: true };
}

/* ===== Кэш одинаковых фраз (приветствие, тест голоса) ===== */
const audioCache = new Map<string, { audio: Uint8Array<ArrayBuffer>; expires: number }>();

function cacheGet(key: string): Uint8Array<ArrayBuffer> | null {
  const hit = audioCache.get(key);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    audioCache.delete(key);
    return null;
  }
  return hit.audio;
}

function cacheSet(key: string, audio: Uint8Array<ArrayBuffer>): void {
  audioCache.set(key, { audio, expires: Date.now() + CACHE_TTL_MS });
  while (audioCache.size > CACHE_MAX_ENTRIES) {
    const oldest = audioCache.keys().next().value;
    if (oldest === undefined) break;
    audioCache.delete(oldest);
  }
}

/* ===== Синтез ===== */
function cleanText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clampRatePct(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number.parseFloat(String(raw ?? ""));
  if (!Number.isFinite(n)) return 0;
  return Math.max(MIN_RATE_PCT, Math.min(MAX_RATE_PCT, Math.round(n)));
}

function rateToSsml(pct: number): string {
  return `${pct >= 0 ? "+" : "-"}${Math.abs(pct)}%`;
}

function isTransient(err: unknown): boolean {
  const e = err as { status?: number; message?: string; code?: string } | null;
  const msg = String(e?.message || err || "");
  return e?.status === 429 || e?.status === 503 || /\b429\b|\b503\b|handshake|timeout|socket|ECONN|ETIMEDOUT|network/i.test(msg);
}

async function synthesize(text: string, voice: string, ratePct: number): Promise<Uint8Array<ArrayBuffer>> {
  const tts = new EdgeTTS({ timeout: SYNTH_TIMEOUT_MS });
  const opts = { rate: rateToSsml(ratePct), pitch: "+0Hz", outputFormat: OUTPUT_FORMAT, timeout: SYNTH_TIMEOUT_MS };
  try {
    const res = await tts.generate(text, voice, opts);
    return new Uint8Array(res.audio);
  } catch (err) {
    if (!isTransient(err)) throw err;
    // Одна повторная попытка: сервис иногда отвечает 429 при всплеске подключений.
    await new Promise((r) => setTimeout(r, 650));
    const res = await tts.generate(text, voice, opts);
    return new Uint8Array(res.audio);
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("Origin") || "-";

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // GET — лёгкая проверка доступности для клиента (200 JSON, без синтеза и без расхода лимита).
  // Если функции нет, шлюз Supabase сам ответит 404 — по этому клиент и отличает «не задеплоено».
  if (req.method === "GET") {
    return json(200, { ok: true, service: "axik-tts" });
  }

  if (req.method !== "POST") {
    return json(405, { error: "Метод не поддерживается" }, { Allow: "POST, OPTIONS" });
  }

  const ip = clientIp(req);
  const limit = rateLimitOk(ip);
  if (!limit.ok) {
    return json(429, { error: "Слишком много запросов озвучки. Попробуйте чуть позже." }, {
      "Retry-After": String(limit.retryAfter || 10),
    });
  }

  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return json(413, { error: "Слишком большой запрос" });
  }
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json(400, { error: "Не удалось прочитать запрос" });
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return json(413, { error: "Слишком большой запрос" });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body");
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { error: "Некорректный JSON" });
  }

  const text = cleanText(body.text);
  if (!text) return json(400, { error: "Пустой текст" });
  if (text.length > MAX_TEXT_CHARS) {
    return json(413, { error: `Текст длиннее ${MAX_TEXT_CHARS} символов` });
  }

  const voice = typeof body.voice === "string" && ALLOWED_VOICES.has(body.voice)
    ? body.voice
    : "ru-RU-DmitryNeural";
  const ratePct = clampRatePct(body.rate);
  const cacheKey = `${voice}|${ratePct}|${text}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return new Response(cached, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "audio/mpeg",
        "Content-Length": String(cached.byteLength),
        "Cache-Control": "no-store",
        "X-Axik-Cache": "hit",
      },
    });
  }

  try {
    const audio = await synthesize(text, voice, ratePct);
    if (!audio.byteLength) return json(502, { error: "Сервис озвучки вернул пустой ответ" });
    cacheSet(cacheKey, audio);
    console.log(`tts: ok voice=${voice} rate=${ratePct}% chars=${text.length} bytes=${audio.byteLength} origin=${origin} ip=${ip}`);
    return new Response(audio, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "audio/mpeg",
        "Content-Length": String(audio.byteLength),
        "Cache-Control": "no-store",
        "X-Axik-Cache": "miss",
      },
    });
  } catch (err) {
    const e = err as { status?: number; code?: string; message?: string } | null;
    console.error(`tts: failed voice=${voice} rate=${ratePct}% chars=${text.length} status=${e?.status ?? "-"} code=${e?.code ?? "-"} msg=${e?.message || err}`);
    return json(502, { error: "Голосовой сервис временно недоступен" });
  }
});
