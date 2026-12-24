// Config resolution: env (wrangler secrets/vars) always wins, otherwise the D1 `settings` table.
// IT mode  -> everything lives in env. Non-IT mode -> the web setup wizard stores it in D1.

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  AI: Ai;
  ASSETS: Fetcher;
  VECTORIZE?: VectorizeIndex;
  BOT_TOKEN?: string;
  OWNER_CHAT_ID?: string;
  ADMIN_TOKEN?: string;
  WEBHOOK_SECRET?: string;
  SETUP_MODE?: string; // "it" | "nonit"
  LOCAL_DEMO?: string; // "1" | "true" (local localhost/127.0.0.1 only)
  DEMO_AUTO_LOGIN?: string; // "1" | "true" (auto-enter demo on local)
}

export interface Ctx {
  env: Env;
  s: Record<string, string>;
  dbOk: boolean;
  /** Run work after the response is sent (ExecutionContext.waitUntil); absent outside a request. */
  bg?: (p: Promise<unknown>) => void;
  /** Set while a Telegram message is handled (inbox.ts): report a finished write, so a retry never repeats it. */
  wrote?: (fact: string) => Promise<void>;
  /** Set while a Telegram message is handled: statements to save in the same transaction as money, so a cut-off can't separate them. */
  mark?: () => D1PreparedStatement[];
  /** Set while a Telegram message is handled: it is now in the chat history. */
  logged?: () => Promise<void>;
}

export const DEFAULT_PROMPT =
  "Bạn là trợ lý cá nhân và cũng là người bạn thân của tôi. Trò chuyện ấm áp, gần gũi, tự nhiên như bạn bè; " +
  "giúp ghi chú, nhắc việc, tóm tắt và trả lời câu hỏi thật đúng trọng tâm. Nếu không chắc thì nói thật, không bịa.";

/** Earlier defaults: a stored copy of one of these is not a user customisation. */
export const LEGACY_PROMPTS = [
  "Bạn là trợ lý cá nhân của tôi. Trả lời ngắn gọn, đúng trọng tâm, bằng ngôn ngữ tôi dùng. " +
    "Giúp ghi chú, nhắc việc, tóm tắt và trả lời câu hỏi. Nếu không chắc thì nói không biết, không bịa.",
];
export const isDefaultPrompt = (v: string) => !v.trim() || v === DEFAULT_PROMPT || LEGACY_PROMPTS.includes(v);

/** Editable settings (web UI) with defaults. Secrets are never listed here. */
export const DEFAULTS: Record<string, string> = {
  ai_enabled: "1",
  // Best model per task (Workers AI catalog as of late 2025).
  model_chat: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  model_vision: "@cf/meta/llama-3.2-11b-vision-instruct",
  model_audio: "@cf/openai/whisper-large-v3-turbo",
  model_parse: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
  model_embed: "@cf/baai/bge-m3",
  // Deepgram Aura-2 — replaces deprecated MeloTTS (gone 2026-11-20).
  model_tts: "@cf/deepgram/aura-2-en",
  system_prompt: DEFAULT_PROMPT,
  bot_name: "Reze",
  user_name: "Tín",
  tone: "ngọt ngào, tinh nghịch, dịu dàng như người yêu",
  language: "Tiếng Việt",
  persona: "reze", // fixed default RAG persona; see src/ai/personas/reze.ts
  bot_pronoun: "em",
  user_pronoun: "anh",
  user_job: "",
  user_interests: "",
  user_about: "",
  memory_auto: "1", // extract lasting facts about the user from chat
  ai_history: "16", // past messages sent with each reply
  timezone: "7", // UTC offset in hours
  max_tokens: "550",
  auto_transcribe: "1", // voice messages -> text with the audio model
  auto_vision: "0", // describe attached photos when chatting
  reply_as_voice: "0", // AI replies on Telegram as audio (TTS)
  tts_voice: "luna", // Aura-2 speaker (luna / asteria / athena / …)
  tts_also_text: "1", // also send text caption alongside voice
  rag_enabled: "1",
  rag_top_k: "4",
  rag_chunk_size: "500",
  rag_min_score: "0.40",
  life_enabled: "1",
  life_default_wallet: "Tiền mặt",
  life_low_balance_warning: "50000",
  life_monthly_budget: "0",
  life_category_budgets: "{}", // {"Ăn uống": 2000000}: monthly limit per category
};

export const SETTING_KEYS = Object.keys(DEFAULTS);

export async function loadCtx(env: Env): Promise<Ctx> {
  const s: Record<string, string> = {};
  try {
    const { results } = await env.DB.prepare("SELECT key,value FROM settings").all<{ key: string; value: string }>();
    for (const r of results) s[r.key] = r.value;
    // Legacy single-model key
    if (!s.model_chat && s.model) s.model_chat = s.model;
    // Drop provider models (need AI Gateway credits) — keep Workers AI @cf/* only.
    // Also drop deprecated MeloTTS so settings fall back to Aura-2.
    for (const k of ["model_chat", "model_vision", "model_audio", "model_parse", "model_embed", "model_tts", "model"] as const) {
      const v = (s[k] ?? "").trim();
      if (v && (!v.startsWith("@cf/") || /melotts/i.test(v))) delete s[k];
    }
    if (/^(ara|eve|sal|rex|leo|melotts)$/i.test((s.tts_voice ?? "").trim())) s.tts_voice = DEFAULTS.tts_voice;
    // Voice reply flow temporarily disabled — keep setting off even if DB still has "1".
    s.reply_as_voice = "0";
    return { env, s, dbOk: true };
  } catch {
    return { env, s, dbOk: false };
  }
}

export const botToken = (c: Ctx) => (c.env.BOT_TOKEN ?? "").trim() || c.s.bot_token || "";
export const ownerId = (c: Ctx) => (c.env.OWNER_CHAT_ID ?? "").trim() || c.s.owner_chat_id || "";
export const webhookSecret = (c: Ctx) => (c.env.WEBHOOK_SECRET ?? "").trim() || c.s.webhook_secret || "";
export const hasAdmin = (c: Ctx) => Boolean((c.env.ADMIN_TOKEN ?? "").trim() || c.s.admin_hash);
export const setupDone = (c: Ctx) => c.s.setup_done === "1";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export function isLocalHost(req: Request): boolean {
  try {
    if (LOCAL_HOSTS.has(new URL(req.url).hostname.toLowerCase())) return true;
  } catch {}
  const host = (req.headers.get("host") ?? "").split(":")[0].toLowerCase();
  return LOCAL_HOSTS.has(host);
}
const isTruthy = (v?: string) => v === "1" || v?.toLowerCase() === "true";
export const isLocalDemo = (req: Request, c: Ctx) => isLocalHost(req) && isTruthy((c.env.LOCAL_DEMO ?? "").trim());
export const isDemoAutoLogin = (req: Request, c: Ctx) => isLocalDemo(req, c) && isTruthy((c.env.DEMO_AUTO_LOGIN ?? "").trim());
export const setupMode = (c: Ctx): "it" | "nonit" | "" => {
  const m = (c.env.SETUP_MODE ?? "").trim() || c.s.setup_mode || (c.env.ADMIN_TOKEN ? "it" : "");
  return m === "it" || m === "nonit" ? m : "";
};

export const getS = (c: Ctx, key: string): string => c.s[key] ?? DEFAULTS[key] ?? "";
export const tzOffset = (c: Ctx): number => {
  const n = Number(getS(c, "timezone"));
  return Number.isFinite(n) && n >= -12 && n <= 14 ? n : 7;
};

export async function setS(c: Ctx, key: string, value: string) {
  await c.env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .bind(key, value).run();
  c.s[key] = value;
}

/**
 * Atomically remove a setting and return the value it had, or null when it was already gone.
 * Two concurrent callers (a double-tapped button) can never both get the value.
 */
export async function takeS(c: Ctx, key: string): Promise<string | null> {
  const row = await c.env.DB.prepare("DELETE FROM settings WHERE key=? RETURNING value")
    .bind(key).first<{ value: string }>();
  delete c.s[key];
  return row?.value ?? null;
}

export async function delS(c: Ctx, key: string) {
  await c.env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key).run();
  delete c.s[key];
}
