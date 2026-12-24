import { Ctx } from "../config";
import { toBase64 } from "../utils";
import { aiText } from "./json";
import { modelFor } from "./models";

/** Describe / OCR an image with the vision model (only called on demand, vision costs more neurons). */
export async function describeImage(
  c: Ctx,
  bytes: ArrayBuffer,
  prompt = "Mô tả ngắn gọn ảnh này bằng tiếng Việt. Nếu có chữ, chép lại chữ đó.",
  maxTokens = 400,
): Promise<string> {
  const model = modelFor(c, "vision");
  const max_tokens = Math.min(1200, Math.max(80, maxTokens));
  const imageArr = [...new Uint8Array(bytes)];

  const runPrompt = () =>
    c.env.AI.run(model as any, {
      prompt,
      image: imageArr,
      max_tokens,
    } as any) as Promise<{ response?: string; description?: string }>;

  // Some CF vision builds prefer messages + base64 image
  const runMessages = () =>
    c.env.AI.run(model as any, {
      messages: [
        { role: "system", content: "Bạn là OCR chính xác. Chỉ trả lời theo yêu cầu, không bịa." },
        { role: "user", content: prompt },
      ],
      image: `data:image/jpeg;base64,${toBase64(bytes)}`,
      max_tokens,
    } as any) as Promise<{ response?: string; description?: string }>;

  let out;
  try {
    out = await runPrompt();
  } catch (e) {
    if (/agree|license|licence/i.test(String((e as Error)?.message ?? e))) {
      await c.env.AI.run(model as any, { prompt: "agree" } as any).catch(() => {});
      out = await runPrompt();
    } else {
      // Fallback API shape
      try {
        out = await runMessages();
      } catch {
        throw e;
      }
    }
  }
  return aiText(out) || (out.description ?? "").trim();
}

/**
 * Dedicated OCR pass — plain text only, no JSON.
 * Prefer this before any structured parse; Llama vision often returns "OCR Text" when asked for JSON.
 */
export async function ocrImage(c: Ctx, bytes: ArrayBuffer): Promise<string> {
  const prompt =
    "Bạn là máy OCR. Nhiệm vụ: chép NGUYÊN VĂN mọi chữ đọc được trên ảnh.\n"
    + "Giữ xuống dòng, dấu gạch đầu dòng, số tiền, mã giao dịch.\n"
    + "Giữ nguyên tiếng Việt (dấu), không dịch, không tóm tắt, không giải thích.\n"
    + "Cấm trả lời: OCR Text, N/A, cannot read, không đọc được (trừ khi ảnh thật sự trống).\n"
    + "Chỉ xuất plain text đã chép được.";

  const text = await describeImage(c, bytes, prompt, 1200);
  return cleanOcrOutput(text);
}

/** Strip model chatter / code fences around OCR output. */
export function cleanOcrOutput(raw: string): string {
  let t = raw.trim();
  // Drop markdown fences
  t = t.replace(/^```(?:\w+)?\s*/i, "").replace(/\s*```$/i, "").trim();
  // Drop common refusal / stub lines
  if (/^(ocr(\s*text)?|n\/a|null|none|i (?:can'?t|cannot) (?:read|see)|không\s*(?:đọc|thấy)|unreadable)[.!]*$/i.test(t)) {
    return "";
  }
  // If model wrapped JSON with ocr_text, pull it out
  const m = t.match(/"ocr_text"\s*:\s*"((?:\\.|[^"\\])*)"/i);
  if (m) {
    try {
      t = JSON.parse(`"${m[1]}"`);
    } catch {
      t = m[1].replace(/\\n/g, "\n");
    }
  }
  // Remove leading "Here is the text:" style
  t = t.replace(/^(?:here(?:'s| is)(?: the)?(?: transcribed)? text[:：]?\s*)/i, "");
  t = t.replace(/^(?:nội dung(?: chữ)?(?: trên ảnh)?[:：]\s*)/i, "");
  return t.trim();
}

/**
 * Second-pass AI check: clean OCR typos, restore line structure, never invent amounts.
 * Uses the cheap parse model (no vision).
 */
export async function verifyOcrText(c: Ctx, ocr: string): Promise<string> {
  const cleaned = cleanOcrOutput(ocr);
  if (!cleaned || cleaned.length < 8) return cleaned;

  try {
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        {
          role: "system",
          content:
            "Bạn kiểm tra lại kết quả OCR tiếng Việt.\n"
            + "Nhiệm vụ: sửa lỗi OCR rõ ràng (thiếu dấu, ký tự lạ), giữ nguyên số tiền và tên thương hiệu.\n"
            + "KHÔNG bịa thêm dòng/số không có trong bản OCR.\n"
            + "KHÔNG tóm tắt. KHÔNG giải thích.\n"
            + "Chỉ trả về plain text đã chỉnh, giữ xuống dòng.",
        },
        { role: "user", content: cleaned.slice(0, 3500) },
      ],
      max_tokens: 900,
    } as any)) as { response?: string };

    const verified = cleanOcrOutput(aiText(out));
    // Prefer verified only if it still looks like real content and didn't collapse to a stub
    if (verified.length >= Math.min(12, cleaned.length * 0.4)) return verified;
  } catch (e) {
    console.error("verifyOcrText", e);
  }
  return cleaned;
}
