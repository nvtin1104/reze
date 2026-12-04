import { Ctx, delS, getS, setS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, fmtVnd, parseVnd } from "../life/types";
import { listWalletBalances, resolveWallet } from "../life/wallets";
import { createNote, noteTitle } from "../notes";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { aiCommandReply } from "./chat";
import { aiParseNote } from "./parse";
import { describeImage } from "./vision";

const PENDING_PREFIX = "pending_receipt:";
const PENDING_TTL_SEC = 600;

export type ParsedReceipt = {
  /** expense = money tx; note = text/document to save; mixed = both; unknown = unclear */
  kind: "expense" | "transfer" | "topup" | "note" | "mixed" | "unknown";
  amount: number | null;
  description: string;
  category: string;
  wallet: string;
  merchant: string;
  note: string;
  /** Full OCR / readable text for saving as a note */
  ocr_text: string;
  raw: string;
};

type PendingReceipt = ParsedReceipt & {
  exp: number;
  file_id: number | null;
};

/** Vision extract: payment screenshots AND general notes/documents. */
export async function parseReceiptImage(c: Ctx, bytes: ArrayBuffer): Promise<ParsedReceipt> {
  const wallets = await listWalletBalances(c).catch(() => []);
  const walletNames = wallets.map((w) => `${w.name}${w.is_debt ? " (nợ)" : ""}`).join(", ") || "Tiền mặt, MoMo, Chuyển khoản";
  const cats = EXPENSE_CATEGORIES.join(", ");

  const prompt =
    "Đọc TOÀN BỘ chữ trên ảnh (OCR). Ảnh có thể là: biên lai MoMo/ngân hàng/hóa đơn, ghi chú, checklist, tài liệu, ảnh chụp chữ.\n"
    + "Chỉ trả JSON hợp lệ, không markdown:\n"
    + '{"kind":"expense"|"transfer"|"topup"|"note"|"mixed"|"unknown",'
    + '"amount":number|null,"description":"...","category":"...","wallet":"...","merchant":"...","note":"...","ocr_text":"..."}\n'
    + "Quy tắc kind:\n"
    + "- expense: thanh toán/chi tiêu có số tiền (MoMo, hóa đơn điện, …)\n"
    + "- topup: nạp tiền vào ví\n"
    + "- transfer: chuyển giữa hai ví/tài khoản\n"
    + "- note: ghi chú, danh sách, tài liệu, chữ cần lưu (không phải giao dịch tiền)\n"
    + "- mixed: vừa có giao dịch tiền vừa có nội dung ghi chú dài đáng lưu\n"
    + "- unknown: không đọc được\n"
    + `- amount: VND nguyên (300000). Ưu tiên \"Tổng tiền\" / \"Số tiền\". Không đọc được → null.\n`
    + `- category một trong: ${cats}\n`
    + `- wallet gần đúng: ${walletNames} (MoMo/Ví MoMo → momo)\n`
    + "- description ngắn (vd Tiền điện PE14000 / học phí…)\n"
    + "- merchant: dịch vụ / người nhận / đơn vị\n"
    + "- ocr_text: chép lại nội dung chữ chính trên ảnh (đầy đủ các dòng quan trọng, giữ số liệu)\n"
    + "- note: ghi chú phụ nếu có trên ảnh\n"
    + "Bắt buộc điền ocr_text khi đọc được chữ.";

  const raw = await describeImage(c, bytes, prompt, 700);
  return normalizeParsed(raw);
}

function extractAmountFromText(text: string): number | null {
  // Prefer "Tổng tiền" / "Số tiền" lines
  const labeled = text.match(/(?:tổng\s*tiền|số\s*tiền|thanh\s*toán|amount)\s*[:：]?\s*([\d.,]+)\s*đ?/i);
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
  return best > 0 ? best : null;
}

function looksLikePayment(text: string): boolean {
  return /(?:momo|zalopay|số\s*tiền|tổng\s*tiền|thanh\s*toán|phí\s*giao\s*dịch|mã\s*khách\s*hàng|nguồn\s*tiền|xác\s*nhận|điện\s*lực|hóa\s*đơn)/i.test(text);
}

function normalizeParsed(raw: string): ParsedReceipt {
  const fallback: ParsedReceipt = {
    kind: "unknown",
    amount: null,
    description: "",
    category: "Khác",
    wallet: "",
    merchant: "",
    note: "",
    ocr_text: raw.slice(0, 2000),
    raw: raw.slice(0, 1200),
  };
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) {
    const amount = extractAmountFromText(raw);
    if (amount) {
      return {
        ...fallback,
        kind: "expense",
        amount,
        description: "Chi tiêu từ ảnh",
        category: guessBillCategory(raw, ""),
        ocr_text: raw.slice(0, 2000),
      };
    }
    if (raw.trim().length > 40) {
      return { ...fallback, kind: "note", ocr_text: raw.slice(0, 2000), description: raw.slice(0, 80) };
    }
    return fallback;
  }
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const kindRaw = String(j.kind ?? "unknown").toLowerCase();
    let kind: ParsedReceipt["kind"] =
      kindRaw === "expense" || kindRaw === "transfer" || kindRaw === "topup"
        || kindRaw === "note" || kindRaw === "mixed"
        ? kindRaw
        : "unknown";

    let amount: number | null = null;
    if (typeof j.amount === "number" && Number.isFinite(j.amount) && j.amount > 0) amount = Math.round(j.amount);
    else if (typeof j.amount === "string") amount = parseVnd(j.amount) ?? (Number(String(j.amount).replace(/[.,\s]/g, "")) || null);

    const ocr = String(j.ocr_text ?? j.ocr ?? j.note ?? "").trim() || raw.slice(0, 2000);
    if (!amount) amount = extractAmountFromText(ocr) ?? extractAmountFromText(raw);

    const cat = String(j.category ?? "Khác").trim();
    const description = String(j.description ?? "").trim().slice(0, 200);
    const merchant = String(j.merchant ?? "").trim().slice(0, 120);
    const category = EXPENSE_CATEGORIES.find((x) => x.toLowerCase() === cat.toLowerCase())
      ?? guessBillCategory(description, merchant + " " + ocr);

    if (kind === "unknown" && amount) kind = "expense";
    if (kind === "unknown" && !amount && ocr.length > 40) kind = "note";
    if (kind === "expense" && amount && ocr.length > 280) kind = "mixed";
    if ((kind === "note" || kind === "unknown") && amount && looksLikePayment(ocr + " " + raw)) {
      kind = ocr.length > 200 ? "mixed" : "expense";
    }

    return {
      kind,
      amount,
      description: description || (amount ? "Chi tiêu từ ảnh" : ocr.slice(0, 80)),
      category,
      wallet: String(j.wallet ?? "").trim().slice(0, 80),
      merchant,
      note: String(j.note ?? "").trim().slice(0, 300),
      ocr_text: ocr.slice(0, 4000),
      raw: raw.slice(0, 1200),
    };
  } catch {
    const amount = extractAmountFromText(raw);
    if (amount) {
      return {
        ...fallback,
        kind: "expense",
        amount,
        description: "Chi tiêu từ ảnh",
        category: guessBillCategory(raw, ""),
      };
    }
    return fallback;
  }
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
    : p.kind === "topup" ? "Có vẻ là giao dịch nạp tiền:"
    : p.kind === "transfer" ? "Có vẻ là chuyển khoản:"
    : p.kind === "mixed" ? "Em đọc được giao dịch + nội dung chữ:"
    : "Em đọc được giao dịch:";

  const lines = [head];
  if (p.amount) lines.push(`• Số tiền: ${fmtVnd(p.amount)}`);
  if (p.description) lines.push(`• Mô tả: ${p.description}`);
  if (p.merchant) lines.push(`• Đơn vị: ${p.merchant}`);
  if (p.amount && p.category) lines.push(`• Danh mục: ${p.category}`);
  if (p.wallet) lines.push(`• Ví: ${p.wallet}`);
  if (p.ocr_text && (p.kind === "note" || p.kind === "mixed")) {
    const preview = p.ocr_text.replace(/\s+/g, " ").slice(0, 220);
    lines.push(`• Nội dung: ${preview}${p.ocr_text.length > 220 ? "…" : ""}`);
  }
  return lines.join("\n");
}

function buildKeyboard(id: string, p: ParsedReceipt): InlineKeyboard {
  const money = Boolean(p.amount && p.amount > 0);
  const noteable = (p.ocr_text?.trim().length ?? 0) >= 20 || p.kind === "note" || p.kind === "mixed";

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
  // note-only
  return [[
    { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
    { text: "Bỏ qua", callback_data: `rx:n:${id}` },
  ]];
}

/**
 * Analyze any image: payment → expense options; text/doc → note options; mixed → both.
 * Returns true if handled (caller should not fall through to "đã lưu tệp").
 */
export async function handleReceiptImage(
  c: Ctx,
  owner: string,
  bytes: ArrayBuffer,
  fileId: number | null,
): Promise<boolean> {
  if (getS(c, "ai_enabled") !== "1") return false;

  let parsed: ParsedReceipt;
  try {
    parsed = await parseReceiptImage(c, bytes);
  } catch (e) {
    console.error("parseReceiptImage", e);
    return false;
  }

  const money = Boolean(parsed.amount && parsed.amount > 0 && getS(c, "life_enabled") === "1");
  const noteable = (parsed.ocr_text?.trim().length ?? 0) >= 20
    || parsed.kind === "note"
    || parsed.kind === "mixed";

  // Nothing useful
  if (!money && !noteable) return false;

  // If money disabled but we have OCR → still offer note
  if (!money && noteable) parsed = { ...parsed, kind: parsed.kind === "unknown" ? "note" : parsed.kind };

  const id = randomToken(8);
  await savePending(c, id, { ...parsed, exp: now() + PENDING_TTL_SEC, file_id: fileId });

  const fact = summaryLines(parsed) + "\nAnh chọn thao tác bên dưới giúp em nhé.";
  const reply = await aiCommandReply(
    c,
    "Anh vừa gửi ảnh. Em đã đọc nội dung (bám sát fact, không bịa số liệu):\n"
      + summaryLines(parsed)
      + "\nHãy hỏi ngắn gọn anh muốn ghi chi tiêu / lưu ghi chú / cả hai / bỏ qua — nhắc có nút bên dưới.",
    fact,
  );

  await sendTgText(c, owner, reply, "ai", buildKeyboard(id, parsed));
  return true;
}

async function saveAsNote(c: Ctx, pending: PendingReceipt): Promise<string> {
  const body = (pending.ocr_text || pending.note || pending.description || "").trim();
  if (!body) throw new Error("Không có nội dung để lưu ghi chú");
  const parsed = await aiParseNote(c, body);
  const title = parsed.title || pending.description || pending.merchant || "Từ ảnh";
  const n = await createNote(c, title, parsed.body || body, pending.file_id ? [pending.file_id] : [], {
    kind: parsed.kind,
    color: parsed.color,
    pinned: parsed.pinned,
  });
  return `Đã lưu ghi chú #${n.id}: ${noteTitle(n.title, n.body)}` + (n.kind === "checklist" ? " (checklist)" : "") + ".";
}

async function saveAsExpense(c: Ctx, pending: PendingReceipt, categoryOverride?: string): Promise<string> {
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
