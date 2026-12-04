import { Ctx } from "../config";
import { modelFor } from "./models";

/** Describe / OCR an image with the vision model (only called on demand, vision costs more neurons). */
export async function describeImage(
  c: Ctx,
  bytes: ArrayBuffer,
  prompt = "Mô tả ngắn gọn ảnh này bằng tiếng Việt. Nếu có chữ, chép lại chữ đó.",
  maxTokens = 400,
): Promise<string> {
  const model = modelFor(c, "vision");
  const run = () =>
    c.env.AI.run(model as any, {
      prompt,
      image: [...new Uint8Array(bytes)],
      max_tokens: Math.min(1000, Math.max(80, maxTokens)),
    } as any) as Promise<{ response?: string; description?: string }>;
  let out;
  try {
    out = await run();
  } catch (e) {
    // Llama vision models need a one-time licence acceptance per account.
    if (/agree|license|licence/i.test(String((e as Error)?.message ?? e))) {
      await c.env.AI.run(model as any, { prompt: "agree" } as any).catch(() => {});
      out = await run();
    } else throw e;
  }
  return (out.response ?? out.description ?? "").trim();
}
