import { Ctx } from "../config";
import { toBase64 } from "../utils";
import { modelFor } from "./models";

export const MAX_AUDIO = 10 * 1024 * 1024;

/** Speech -> text with the audio model (whisper). */
export async function transcribe(c: Ctx, bytes: ArrayBuffer): Promise<string> {
  if (bytes.byteLength > MAX_AUDIO) throw new Error("Âm thanh quá lớn để chuyển thành văn bản (tối đa 10MB)");
  const out = (await c.env.AI.run(modelFor(c, "audio") as any, { audio: toBase64(bytes) } as any)) as { text?: string };
  return (out.text ?? "").trim();
}
