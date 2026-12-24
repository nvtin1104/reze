export type ModelKind = "chat" | "vision" | "audio" | "parse" | "embed" | "tts";

/** Labeled presets shown in Settings → Model AI (value, label). First = recommended default. Shared with the web page. */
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
    ["@cf/deepgram/aura-2-en", "Aura-2 EN — Deepgram (thay MeloTTS)"],
  ],
};
