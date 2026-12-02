import { Ctx, DEFAULTS, getS } from "../config";

/** One model per task. Each is a setting (editable on the web) with a best-default. */
export type ModelKind = "chat" | "vision" | "audio" | "parse" | "embed" | "tts";

/** Provider / non-Workers-AI ids (need AI Gateway Unified Billing). Force free @cf defaults instead. */
const isProviderModel = (id: string) => Boolean(id) && !id.startsWith("@cf/");

export const modelFor = (c: Ctx, kind: ModelKind): string => {
  const raw = getS(c, `model_${kind}`).trim() || getS(c, "model_chat") || DEFAULTS[`model_${kind}`] || DEFAULTS.model_chat;
  if (isProviderModel(raw)) return DEFAULTS[`model_${kind}`] || DEFAULTS.model_chat;
  return raw;
};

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
    ["@cf/myshell-ai/melotts", "MeloTTS — miễn phí Workers AI (mặc định)"],
  ],
};

/** Workers AI error 4006: the daily free neuron allocation is used up (resets 00:00 UTC). */
export const isQuotaError = (e: unknown) => /4006|daily free allocation|neurons/i.test(String((e as Error)?.message ?? e));
export const QUOTA_MSG = "Hết lượt AI miễn phí hôm nay. Bot sẽ trả lời lại sau 7h sáng (00:00 UTC).";

/** Legacy: third-party models via AI Gateway Unified Billing (no longer selectable in UI). */
export const isBillingError = (e: unknown) =>
  /2021|insufficient unified billing|unified billing credits|add additional credits/i.test(String((e as Error)?.message ?? e));
export const BILLING_MSG =
  "Hết credit AI Gateway (model nhà cung cấp). Bot đã chuyển sang model Workers AI miễn phí (@cf/…). Thử lại; nếu vẫn lỗi, reset Model AI về mặc định trong Cài đặt.";

export const aiErrorText = (e: unknown) =>
  isQuotaError(e) ? QUOTA_MSG
  : isBillingError(e) ? BILLING_MSG
  : "Không thể kết nối Workers AI: " + String((e as Error)?.message ?? e);
