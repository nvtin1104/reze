import { Ctx, DEFAULTS, getS } from "../config";

/** One model per task. Each is a setting (editable on the web) with a best-default. */
export type ModelKind = "chat" | "vision" | "audio" | "parse" | "embed" | "tts";

export const modelFor = (c: Ctx, kind: ModelKind): string =>
  getS(c, `model_${kind}`).trim() || getS(c, "model_chat") || DEFAULTS[`model_${kind}`] || DEFAULTS.model_chat;

/** Labeled presets shown in Settings → Model AI (value, label). First = recommended default. */
export const MODEL_PRESETS: Record<`model_${ModelKind}`, [string, string][]> = {
  model_chat: [
    ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "Llama 3.3 70B — tốt nhất (mặc định)"],
    ["@cf/meta/llama-3.1-8b-instruct-fp8-fast", "Llama 3.1 8B — nhanh, rẻ"],
    ["@cf/meta/llama-3.2-3b-instruct", "Llama 3.2 3B — siêu rẻ"],
  ],
  model_vision: [
    ["@cf/meta/llama-3.2-11b-vision-instruct", "Llama 3.2 11B Vision — tốt nhất (mặc định)"],
  ],
  model_audio: [
    ["@cf/openai/whisper-large-v3-turbo", "Whisper Large v3 Turbo — tốt nhất (mặc định)"],
    ["@cf/openai/whisper", "Whisper — nhẹ hơn"],
  ],
  model_parse: [
    ["@cf/meta/llama-3.1-8b-instruct-fp8-fast", "Llama 3.1 8B — tốt cho tiếng Việt (mặc định)"],
    ["@cf/meta/llama-3.2-3b-instruct", "Llama 3.2 3B — rẻ (dễ lỗi dấu)"],
  ],
  model_embed: [
    ["@cf/baai/bge-m3", "BGE-M3 — đa ngữ / Vectorize (mặc định)"],
    ["@cf/baai/bge-base-en-v1.5", "BGE base EN — chỉ tiếng Anh"],
  ],
  model_tts: [
    ["xai/grok-tts", "Grok TTS — tiếng Việt tốt (mặc định)"],
    ["@cf/myshell-ai/melotts", "MeloTTS — chủ yếu tiếng Anh"],
  ],
};

/** Workers AI error 4006: the daily free neuron allocation is used up (resets 00:00 UTC). */
export const isQuotaError = (e: unknown) => /4006|daily free allocation|neurons/i.test(String((e as Error)?.message ?? e));
export const QUOTA_MSG = "Hết lượt AI miễn phí hôm nay. Bot sẽ trả lời lại sau 7h sáng (00:00 UTC).";

export const aiErrorText = (e: unknown) =>
  isQuotaError(e) ? QUOTA_MSG : "Không thể kết nối Workers AI: " + String((e as Error)?.message ?? e);
