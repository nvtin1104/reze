import { Ctx, getS } from "../config";
import { toBase64 } from "../utils";
import { modelFor } from "./models";

export const MAX_AUDIO = 10 * 1024 * 1024;
export const MAX_TTS_CHARS = 1500;

/** Map UI language setting → BCP-47 / Whisper / Grok code. */
export function speechLang(c: Ctx): string {
  const lang = getS(c, "language").trim().toLowerCase();
  if (!lang || lang.includes("việt") || lang.includes("viet") || lang === "vi" || lang.startsWith("vi-")) return "vi";
  if (lang.includes("english") || lang.includes("anh") || lang === "en" || lang.startsWith("en-")) return "en";
  if (lang.includes("中") || lang.includes("chinese") || lang === "zh" || lang.startsWith("zh")) return "zh";
  if (lang.includes("日本") || lang.includes("japanese") || lang === "ja") return "ja";
  if (lang.includes("한국") || lang.includes("korean") || lang === "ko") return "ko";
  // Free-form "Tiếng Việt" / ISO codes
  const iso = lang.match(/\b([a-z]{2})(?:-[a-z]{2})?\b/);
  return iso?.[1] ?? "vi";
}

/** Speech -> text with the audio model (whisper). Prefers Vietnamese when language is Tiếng Việt. */
export async function transcribe(c: Ctx, bytes: ArrayBuffer): Promise<string> {
  if (bytes.byteLength > MAX_AUDIO) throw new Error("Âm thanh quá lớn để chuyển thành văn bản (tối đa 10MB)");
  const lang = speechLang(c);
  const out = (await c.env.AI.run(modelFor(c, "audio") as any, {
    audio: toBase64(bytes),
    ...(lang ? { language: lang } : {}),
  } as any)) as { text?: string };
  return (out.text ?? "").trim();
}

export type TtsResult = { bytes: ArrayBuffer; mime: string; voice: string; lang: string };

function fromBase64(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function decodeTtsOutput(out: unknown): Promise<{ bytes: ArrayBuffer; mime: string }> {
  if (out instanceof ArrayBuffer) return { bytes: out, mime: "audio/mpeg" };
  if (out instanceof Uint8Array) {
    const copy = new Uint8Array(out.byteLength);
    copy.set(out);
    return { bytes: copy.buffer, mime: "audio/mpeg" };
  }
  const o = out as { audio?: string; result?: { audio?: string } };
  const audio = o?.audio ?? o?.result?.audio;
  if (typeof audio === "string") {
    if (/^https?:\/\//i.test(audio)) {
      const res = await fetch(audio);
      if (!res.ok) throw new Error(`Không tải được audio TTS (${res.status})`);
      return { bytes: await res.arrayBuffer(), mime: res.headers.get("content-type") || "audio/mpeg" };
    }
    return { bytes: fromBase64(audio), mime: "audio/mpeg" };
  }
  throw new Error("Model TTS không trả về audio");
}

/**
 * Text → speech for Reze. Uses Grok TTS with Vietnamese by default.
 * `voice` falls back to setting `tts_voice` (ara = ấm, hợp persona).
 */
export async function synthesize(
  c: Ctx,
  text: string,
  opts?: { voice?: string; lang?: string },
): Promise<TtsResult> {
  const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_TTS_CHARS);
  if (!clean) throw new Error("Không có văn bản để đọc");
  const lang = opts?.lang || speechLang(c);
  const voice = (opts?.voice || getS(c, "tts_voice") || "ara").trim().toLowerCase() || "ara";
  const model = modelFor(c, "tts");

  let raw: unknown;
  if (model.includes("melotts")) {
    raw = await c.env.AI.run(model as any, { prompt: clean, lang: lang === "vi" ? "en" : lang } as any);
  } else {
    // xai/grok-tts — supports vi natively
    raw = await c.env.AI.run(model as any, {
      text: clean,
      language: lang,
      voice_id: voice,
      text_normalization: true,
      output_format: { codec: "mp3", sample_rate: 24000, bit_rate: 128000 },
    } as any);
  }
  const decoded = await decodeTtsOutput(raw);
  return { ...decoded, voice, lang };
}
