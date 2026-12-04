import { Ctx, delS, getS, setS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, fmtVnd, parseVnd } from "../life/types";
import { listWalletBalances, resolveWallet } from "../life/wallets";
import { createNote, noteTitle } from "../notes";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { aiCommandReply } from "./chat";
import { modelFor } from "./models";
import { aiParseNote } from "./parse";
import { cleanOcrOutput, ocrImage, verifyOcrText } from "./vision";

const PENDING_PREFIX = "pending_receipt:";
const PENDING_TTL_SEC = 600;

export type ParsedReceipt = {
  kind: "expense" | "transfer" | "topup" | "note" | "mixed" | "unknown";
  amount: number | null;
  description: string;
  category: string;
  wallet: string;
  merchant: string;
  note: string;
  ocr_text: string;
  raw: string;
};

/** Explicit request from caption — skip confirm and execute. */
export type CaptionIntent = "note" | "expense" | "both" | "analyze" | null;

type PendingReceipt = ParsedReceipt & {
  exp: number;
  file_id: number | null;
};

/** Placeholder / failed OCR from vision models (never save these as notes). */
export function isBadOcr(text: string): boolean {
  const t = cleanOcrOutput(text);
  if (!t) return true;
  if (t.length < 8) return true;
  if (/^(ocr(\s*text)?|n\/a|null|none|unknown|unreadable|không\s*(đọc|thấy)|no\s*text|image|photo)[.!]*$/i.test(t)) return true;
  if (/^\[?ảnh đính kèm/i.test(t)) return true;
  if (/^ocr\b/i.test(t) && t.length < 40) return true;
  if (/transcribe every readable|do not (?:translate|summarize)|chép nguyên văn|bạn là máy ocr/i.test(t) && t.length < 120) return true;
  return false;
}

export function isNoteCaption(caption: string): boolean {
  return /(?:ghi\s*chú|note\b|lưu\s*(?:lại|giúp)|checklist)/i.test(caption);
}

export function isExpenseCaption(caption: string): boolean {
  return /(?:ghi\s*chi|lưu\s*chi|ghi\s*sổ|chi\s*tiêu|thêm\s*chi|ghi\s*(?:vào\s*)?(?:sổ|expense)|lưu\s*(?:giao\s*dịch|bill|hóa\s*đơn))/i.test(caption);
}

/** Parse what the user already asked for in the caption. */
export function captionIntent(caption: string): CaptionIntent {
  const t = caption.trim();
  if (!t) return null;
  const note = isNoteCaption(t);
  const expense = isExpenseCaption(t);
  const both = /(?:cả\s*hai|ghi\s*hết|lưu\s*hết|ghi\s*chi.+ghi\s*chú|ghi\s*chú.+ghi\s*chi)/i.test(t);
  const analyze = /(?:phân\s*tích|đọc\s*(?:giúp|hộ|cho)|xem\s*(?:giúp|hộ|cho)|check|phân\s*loại)/i.test(t);
  if (both || (note && expense)) return "both";
  if (expense) return "expense";
  if (note) return "note";
  if (analyze) return "analyze";
  // Generic "giúp a" / "nhờ em" with image → treat as analyze (no auto-write)
  if (/(?:giúp|hộ\s*a|nhờ\s*em|xem\s*giúp)/i.test(t)) return "analyze";
  return null;
}

function extractAmountFromText(text: string): number | null {
  const labeled = text.match(/(?:tổng\s*tiền|số\s*tiền|thanh\s*toán|amount|đã\s*trừ|thành\s*công)\s*[:：]?\s*([\d.,]+)\s*đ?/i);
  if (labeled) {
    const n = parseVnd(labeled[1] + "đ") ?? Number(labeled[1].replace(/[.,\s]/g, ""));
    if (n > 0) return Math.round(n);
  }
  const all = [...text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*đ/gi)];
  let best = 0;
  for (const m of all) {
    const n = parseVnd(m[0]) ?? Number(m[1].replace(/[.,\s]/g, ""));
    if (n > best && n < 1e12) best = n;
  }
  // MoMo often shows amount without đ on big numbers
  if (!best) {
    const bare = [...text.matchAll(/(?:^|\s)(\d{1,3}(?:[.,]\d{3}){1,4})(?:\s|$)/gm)];
    for (const m of bare) {
      const n = Number(m[1].replace(/[.,\s]/g, ""));
      if (n >= 1000 && n > best && n < 1e12) best = n;
    }
  }
  return best > 0 ? best : null;
}

function looksLikePayment(text: string): boolean {
  return /(?:momo|zalopay|vpbank|vietcombank|mb\s*bank|số\s*tiền|tổng\s*tiền|thanh\s*toán|phí\s*giao\s*dịch|mã\s*(?:khách\s*hàng|giao\s*dịch|gd)|nguồn\s*tiền|điện\s*lực|hóa\s*đơn|ví\s*momo|chuyển\s*tiền|đã\s*trừ|giao\s*dịch\s*thành\s*công)/i.test(text);
}

function guessBillCategory(desc: string, merchant: string): string {
  const d = `${desc} ${merchant}`.toLowerCase();
  if (/điện|evn|điện\s*lực|power/.test(d)) return "Hóa đơn";
  if (/nước|cước|internet|wifi|viettel|vnpt|fpt|học\s*phí|đại\s*học|luật/.test(d)) return "Hóa đơn";
  if (/grab|be\b|xăng|taxi/.test(d)) return "Di chuyển";
  if (/shopee|lazada|tiki|mua/.test(d)) return "Mua sắm";
  if (/phở|cơm|cafe|ăn/.test(d)) return "Ăn uống";
  return "Khác";
}

function firstTitleLine(ocr: string): string {
  return ocr.split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).find((l) => l.length >= 2 && !isBadOcr(l)) || "Từ ảnh";
}

function guessWallet(ocr: string): string {
  if (/momo/i.test(ocr)) return "momo";
  if (/zalopay/i.test(ocr)) return "zalopay";
  if (/tiền\s*mặt|cash/i.test(ocr)) return "tiền mặt";
  if (/vietcombank|vcb|mb\s*bank|vpbank|techcombank|bidv|agribank|ngân\s*hàng/i.test(ocr)) return "ngân hàng";
  return "";
}

/** Classify OCR text with the cheap parse model (no vision) — always analyzes transactions. */
async function classifyOcrText(c: Ctx, ocr: string, caption: string): Promise<ParsedReceipt> {
  const wallets = await listWalletBalances(c).catch(() => []);
  const walletNames = wallets.map((w) => w.name).join(", ") || "Tiền mặt, MoMo, Chuyển khoản";
  const cats = EXPENSE_CATEGORIES.join(", ");
  const intent = captionIntent(caption);
  const amountHint = extractAmountFromText(ocr);
  const payment = looksLikePayment(ocr);

  const base: ParsedReceipt = {
    kind: intent === "note" && !payment
      ? "note"
      : payment && amountHint
        ? (ocr.length > 220 ? "mixed" : "expense")
        : amountHint
          ? "expense"
          : intent === "note"
            ? "note"
            : "unknown",
    amount: amountHint,
    description: firstTitleLine(ocr),
    category: guessBillCategory(ocr, ""),
    wallet: guessWallet(ocr),
    merchant: "",
    note: "",
    ocr_text: ocr.slice(0, 4000),
    raw: ocr.slice(0, 1200),
  };

  if (getS(c, "ai_enabled") !== "1") return base;

  try {
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        {
          role: "system",
          content:
            "Phân tích ảnh đã OCR: luôn tìm giao dịch tiền (số tiền, danh mục, ví, đơn vị) VÀ nội dung ghi chú nếu có.\n"
            + "Chỉ trả JSON, không markdown:\n"
            + '{"kind":"expense"|"transfer"|"topup"|"note"|"mixed","amount":number|null,'
            + '"description":"...","category":"...","wallet":"...","merchant":"..."}\n'
            + `- category một trong: ${cats}\n`
            + `- wallet gần đúng: ${walletNames}\n`
            + "- expense/transfer/topup nếu có thanh toán/số tiền; note nếu chỉ tài liệu/danh sách; mixed nếu vừa tiền vừa chữ dài.\n"
            + "- amount là VND nguyên hoặc null. Không bịa số không có trong OCR.\n"
            + "- Ưu tiên nhận diện hóa đơn/MoMo/chuyển khoản dù user chỉ bảo ghi chú.",
        },
        {
          role: "user",
          content:
            (caption ? `Chú thích user: ${caption.slice(0, 200)}\n` : "")
            + (intent ? `Ý định caption: ${intent}\n` : "")
            + `OCR (đã AI kiểm tra):\n${ocr.slice(0, 2500)}`,
        },
      ],
      max_tokens: 280,
    } as any)) as { response?: string };

    const m = (out.response ?? "").match(/\{[\s\S]*\}/);
    if (!m) return base;
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const kindRaw = String(j.kind ?? base.kind).toLowerCase();
    const kind: ParsedReceipt["kind"] =
      kindRaw === "expense" || kindRaw === "transfer" || kindRaw === "topup"
        || kindRaw === "note" || kindRaw === "mixed"
        ? kindRaw
        : base.kind;

    let amount: number | null = amountHint;
    if (typeof j.amount === "number" && j.amount > 0) amount = Math.round(j.amount);
    else if (typeof j.amount === "string") amount = parseVnd(j.amount) ?? amount;

    const cat = String(j.category ?? "").trim();
    const category = EXPENSE_CATEGORIES.find((x) => x.toLowerCase() === cat.toLowerCase())
      ?? guessBillCategory(String(j.description ?? ""), String(j.merchant ?? "") + " " + ocr);

    let finalKind = kind;
    // Always surface money when OCR has a payment + amount
    if (amount && payment && finalKind === "note") finalKind = ocr.length > 200 ? "mixed" : "expense";
    if (amount && payment && intent === "note") finalKind = "mixed";
    if (intent === "expense" && amount) finalKind = "expense";
    if (intent === "note" && !amount) finalKind = "note";
    if (intent === "both") finalKind = amount ? "mixed" : "note";

    return {
      kind: finalKind,
      amount,
      description: String(j.description ?? "").trim().slice(0, 200) || firstTitleLine(ocr),
      category,
      wallet: String(j.wallet ?? "").trim().slice(0, 80) || base.wallet,
      merchant: String(j.merchant ?? "").trim().slice(0, 120),
      note: "",
      ocr_text: ocr.slice(0, 4000),
      raw: ocr.slice(0, 1200),
    };
  } catch (e) {
    console.error("classifyOcrText", e);
    return base;
  }
}

/**
 * OCR → AI verify → classify (transactions + notes).
 * Optional `fullBytes` = full-res retry if preview OCR fails.
 */
export async function parseReceiptImage(
  c: Ctx,
  bytes: ArrayBuffer,
  caption = "",
  fullBytes?: ArrayBuffer | null,
): Promise<ParsedReceipt> {
  let ocr = "";
  try {
    ocr = await ocrImage(c, bytes);
  } catch (e) {
    console.error("ocrImage preview", e);
  }

  if (isBadOcr(ocr) && fullBytes && fullBytes.byteLength !== bytes.byteLength) {
    try {
      ocr = await ocrImage(c, fullBytes);
    } catch (e) {
      console.error("ocrImage full", e);
    }
  }

  ocr = cleanOcrOutput(ocr);

  if (!isBadOcr(ocr)) {
    try {
      ocr = await verifyOcrText(c, ocr);
    } catch (e) {
      console.error("verifyOcrText", e);
    }
    ocr = cleanOcrOutput(ocr);
  }

  if (isBadOcr(ocr)) {
    return {
      kind: "unknown",
      amount: null,
      description: "",
      category: "Khác",
      wallet: "",
      merchant: "",
      note: "",
      ocr_text: "",
      raw: "",
    };
  }

  return classifyOcrText(c, ocr, caption);
}

async function savePending(c: Ctx, id: string, data: PendingReceipt) {
  await setS(c, PENDING_PREFIX + id, JSON.stringify(data));
}

async function loadPending(c: Ctx, id: string): Promise<PendingReceipt | null> {
  const raw = (c.s[PENDING_PREFIX + id] ?? "").trim();
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingReceipt;
    if (!p || p.exp < now()) {
      await delS(c, PENDING_PREFIX + id);
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

async function clearPending(c: Ctx, id: string) {
  await delS(c, PENDING_PREFIX + id);
}

function summaryLines(p: ParsedReceipt): string {
  const head =
    p.kind === "note" ? "Em đọc được nội dung ghi chú/tài liệu:"
    : p.kind === "topup" ? "Phân tích giao dịch nạp tiền:"
    : p.kind === "transfer" ? "Phân tích chuyển khoản:"
    : p.kind === "mixed" ? "Phân tích giao dịch + nội dung chữ:"
    : "Phân tích giao dịch:";

  const lines = [head];
  if (p.amount) lines.push(`• Số tiền: ${fmtVnd(p.amount)}`);
  if (p.description) lines.push(`• Mô tả: ${p.description}`);
  if (p.merchant) lines.push(`• Đơn vị: ${p.merchant}`);
  if (p.amount && p.category) lines.push(`• Danh mục: ${p.category}`);
  if (p.wallet) lines.push(`• Ví: ${p.wallet}`);
  if (p.ocr_text && (p.kind === "note" || p.kind === "mixed" || !p.amount)) {
    const preview = p.ocr_text.replace(/\s+/g, " ").slice(0, 280);
    lines.push(`• Nội dung: ${preview}${p.ocr_text.length > 280 ? "…" : ""}`);
  }
  return lines.join("\n");
}

function hasUsableNote(p: ParsedReceipt): boolean {
  return !isBadOcr(p.ocr_text) && p.ocr_text.trim().length >= 12;
}

function buildKeyboard(id: string, p: ParsedReceipt): InlineKeyboard {
  const money = Boolean(p.amount && p.amount > 0);
  const noteable = hasUsableNote(p);

  if (money && noteable) {
    return [
      [
        { text: "Ghi chi tiêu", callback_data: `rx:y:${id}` },
        { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
      ],
      [
        { text: "Cả hai", callback_data: `rx:a:${id}` },
        { text: "Bỏ qua", callback_data: `rx:n:${id}` },
      ],
    ];
  }
  if (money) {
    const rows: InlineKeyboard = [[
      { text: "Ghi chi tiêu", callback_data: `rx:y:${id}` },
      { text: "Bỏ qua", callback_data: `rx:n:${id}` },
    ]];
    if (/hóa đơn|điện|nước|học/i.test(p.category + p.description + p.merchant)) {
      rows.push([{ text: "Ghi (Hóa đơn)", callback_data: `rx:b:${id}` }]);
    }
    return rows;
  }
  return [[
    { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
    { text: "Bỏ qua", callback_data: `rx:n:${id}` },
  ]];
}

async function saveAsNote(c: Ctx, pending: PendingReceipt | ParsedReceipt & { file_id: number | null }): Promise<string> {
  const body = (pending.ocr_text || "").trim();
  if (isBadOcr(body)) throw new Error("Chưa đọc được chữ trong ảnh để lưu ghi chú");
  const parsed = await aiParseNote(c, body);
  const firstLine = firstTitleLine(body);
  let title = (parsed.title && !isBadOcr(parsed.title) ? parsed.title : "")
    || (pending.description && !isBadOcr(pending.description) ? pending.description : "")
    || firstLine;
  if (isBadOcr(title)) title = firstLine;
  const noteBody = !isBadOcr(parsed.body) && parsed.body.trim() ? parsed.body : body;
  const n = await createNote(c, title, noteBody, pending.file_id ? [pending.file_id] : [], {
    kind: parsed.kind,
    color: parsed.color,
    pinned: parsed.pinned,
  });
  return `Đã lưu ghi chú #${n.id}: ${noteTitle(n.title, n.body)}` + (n.kind === "checklist" ? " (checklist)" : "") + ".";
}

async function saveAsExpense(
  c: Ctx,
  pending: PendingReceipt | ParsedReceipt & { file_id: number | null },
  categoryOverride?: string,
): Promise<string> {
  if (!(pending.amount && pending.amount > 0)) throw new Error("Chưa đọc được số tiền để ghi chi");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt");
  const category = categoryOverride || pending.category;
  const w = await resolveWallet(c, pending.wallet || "momo");
  const desc = pending.description || pending.merchant || "Chi tiêu từ ảnh";
  const [created] = await createExpenses(c, [{
    amount: pending.amount,
    description: desc,
    category,
    wallet_id: w.id,
    merchant: pending.merchant,
    note: pending.note || pending.ocr_text.slice(0, 200),
    source: "telegram_receipt",
    file_id: pending.file_id,
  }]);
  const bal = (await listWalletBalances(c)).find((x) => x.id === w.id);
  return `Đã ghi ${created?.code ?? "chi tiêu"}: ${desc} ${fmtVnd(pending.amount)} `
    + `(${category}) từ ví ${w.name}.`
    + (bal ? ` Số dư ${w.name}: ${fmtVnd(bal.current_balance)}.` : "");
}

/**
 * Analyze image. If caption already states intent → execute immediately (no confirm).
 * Always analyzes transactions when payment text is present.
 */
export async function handleReceiptImage(
  c: Ctx,
  owner: string,
  bytes: ArrayBuffer,
  fileId: number | null,
  caption = "",
  fullBytes?: ArrayBuffer | null,
): Promise<boolean> {
  if (getS(c, "ai_enabled") !== "1") return false;

  const intent = captionIntent(caption);

  let parsed: ParsedReceipt;
  try {
    parsed = await parseReceiptImage(c, bytes, caption, fullBytes);
  } catch (e) {
    console.error("parseReceiptImage", e);
    return false;
  }

  const money = Boolean(parsed.amount && parsed.amount > 0 && getS(c, "life_enabled") === "1");
  const noteable = hasUsableNote(parsed);

  if (!money && !noteable) {
    if (intent === "note" || intent === "expense" || intent === "both" || isNoteCaption(caption)) {
      await sendTgText(
        c,
        owner,
        "Em chưa đọc được chữ trong ảnh. Anh gửi lại ảnh rõ chữ hơn (PNG/screenshot nét) hoặc gõ nội dung giúp em nhé.",
        "system",
      );
      return true;
    }
    return false;
  }

  if (!money && noteable) parsed = { ...parsed, kind: "note" };
  if (intent === "note" && noteable && money) parsed = { ...parsed, kind: "mixed" };
  if (intent === "expense" && money) parsed = { ...parsed, kind: "expense" };
  if (intent === "both") parsed = { ...parsed, kind: money && noteable ? "mixed" : money ? "expense" : "note" };

  const pendingBase = { ...parsed, file_id: fileId };

  // Caption already states what to do → execute, no confirm buttons.
  if (intent === "note" || intent === "expense" || intent === "both") {
    try {
      const parts: string[] = [];
      // Always include transaction analysis in the reply when money was found
      if (money) parts.push(summaryLines({ ...parsed, kind: parsed.kind === "note" ? "expense" : parsed.kind }));

      if ((intent === "expense" || intent === "both") && money) {
        parts.push(await saveAsExpense(c, pendingBase));
      } else if (money && intent === "note") {
        // User asked note only — still report the analyzed transaction, don't auto-write money
        parts.push("(Chưa ghi sổ chi tiêu — anh bảo ghi chú. Nói \"ghi chi\" nếu muốn lưu giao dịch.)");
      }

      if ((intent === "note" || intent === "both") && noteable) {
        parts.push(await saveAsNote(c, pendingBase));
      } else if (intent === "expense" && !money && noteable) {
        // Asked expense but no amount — fall through to confirm UI below
        throw new Error("__need_confirm__");
      }

      const fact = parts.join("\n");
      const reply = await aiCommandReply(
        c,
        "Anh đã nêu rõ yêu cầu kèm ảnh. Em đã OCR + AI kiểm tra và thực hiện luôn (không hỏi xác nhận lại). Kết quả thật:\n"
          + fact
          + "\nBáo ngắn gọn đúng giọng Reze.",
        fact,
      );
      await sendTgText(c, owner, reply, "ai");
      return true;
    } catch (e) {
      if ((e as Error).message !== "__need_confirm__") {
        console.error("receipt auto", e);
        await sendTgText(c, owner, (e as Error).message || "Lỗi xử lý ảnh", "system");
        return true;
      }
      // fall through to confirm UI
    }
  }

  // analyze intent or no caption: show analysis; confirm only when writing
  if (intent === "analyze") {
    const fact = summaryLines(parsed)
      + (money || noteable ? "\nAnh chọn nút bên dưới nếu muốn lưu — hoặc bỏ qua." : "");
    const reply = await aiCommandReply(
      c,
      "Anh nhờ phân tích ảnh. Em đã OCR + AI kiểm tra lại. Báo đúng fact sau, hỏi ngắn nếu muốn lưu:\n" + summaryLines(parsed),
      fact,
    );
    if (money || noteable) {
      const id = randomToken(8);
      await savePending(c, id, { ...parsed, exp: now() + PENDING_TTL_SEC, file_id: fileId });
      await sendTgText(c, owner, reply, "ai", buildKeyboard(id, parsed));
    } else {
      await sendTgText(c, owner, reply, "ai");
    }
    return true;
  }

  // No explicit write intent → analyze + confirm before write
  const id = randomToken(8);
  await savePending(c, id, { ...parsed, exp: now() + PENDING_TTL_SEC, file_id: fileId });

  const fact = summaryLines(parsed) + "\nAnh chọn thao tác bên dưới giúp em nhé.";
  const reply = await aiCommandReply(
    c,
    "Anh gửi ảnh không kèm yêu cầu ghi rõ. Em đã OCR + AI kiểm tra và phân tích giao dịch/ghi chú:\n"
      + summaryLines(parsed)
      + "\nHỏi ngắn muốn ghi chi tiêu / lưu ghi chú / cả hai / bỏ qua — có nút bên dưới.",
    fact,
  );

  await sendTgText(c, owner, reply, "ai", buildKeyboard(id, parsed));
  return true;
}

/** Inline buttons `rx:<y|n|b|o|a>:<id>`. */
export async function handleReceiptCallback(
  c: Ctx,
  act: string,
  id: string,
  msg?: { chat_id: number; message_id: number },
): Promise<string> {
  const pending = await loadPending(c, id);
  if (!pending) {
    if (msg) {
      await tg(c, "editMessageText", undefined, {
        chat_id: msg.chat_id,
        message_id: msg.message_id,
        text: "Giao dịch này đã hết hạn hoặc đã xử lý.",
      }).catch(() => {});
    }
    return "Hết hạn";
  }

  if (act === "n") {
    await clearPending(c, id);
    const line = "Đã bỏ qua, không lưu.";
    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line }).catch(() => {});
    return "Đã bỏ qua";
  }

  try {
    const parts: string[] = [];
    if (act === "y" || act === "b" || act === "a") {
      parts.push(await saveAsExpense(c, pending, act === "b" ? "Hóa đơn" : undefined));
    }
    if (act === "o" || act === "a") {
      parts.push(await saveAsNote(c, pending));
    }
    if (!parts.length) return "Không hợp lệ";

    await clearPending(c, id);
    const line = parts.join("\n");
    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line.slice(0, 4000) }).catch(() => {});
    return act === "o" ? "Đã lưu ghi chú" : act === "a" ? "Đã ghi cả hai" : "Đã ghi sổ";
  } catch (e) {
    console.error("receipt confirm", e);
    return (e as Error).message || "Lỗi lưu";
  }
}
