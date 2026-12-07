import { Ctx, delS, getS, setS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, fmtVnd, normalizeCategory, parseVnd } from "../life/types";
import { listWalletBalances, recordTransfer, resolveWallet } from "../life/wallets";
import { createNote, noteTitle } from "../notes";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { aiCommandReply } from "./chat";
import { modelFor } from "./models";
import { aiParseNote } from "./parse";
import { cleanOcrOutput, ocrImage, verifyOcrText } from "./vision";

const PENDING_PREFIX = "pending_receipt:";
const LATEST_KEY = "pending_receipt_latest";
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
  /** Bank SMS: "out" = tiền ra (chi tiêu), "in" = tiền vào. */
  flow?: "out" | "in" | "";
  txn_date?: string;
  txn_time?: string;
  /** Số dư sau giao dịch — không bao giờ dùng làm số tiền chi. */
  balance?: number | null;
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

/** Drop the vision stub bot.ts appends so it doesn't change the user's ask. */
function captionBody(caption: string): string {
  return caption.replace(/\n?\[Ảnh đính kèm:[\s\S]*$/i, "").trim();
}

export function isNoteCaption(caption: string): boolean {
  return /(?:ghi\s*chú|note\b|lưu\s*(?:lại|giúp)|checklist)/i.test(captionBody(caption));
}

export function isExpenseCaption(caption: string): boolean {
  const t = captionBody(caption);
  return /(?:ghi\s*chi|lưu\s*chi|ghi\s*sổ|chi\s*tiêu|thêm\s*chi|ghi\s*(?:vào\s*)?(?:sổ|expense)|lưu\s*(?:giao\s*dịch|bill|hóa\s*đơn)|ghi\s*tiền|lưu\s*tiền|ghi\s*(?:khoản|giao\s*dịch|bill))/i.test(t);
}

/** Parse what the user already asked for in the caption. */
export function captionIntent(caption: string): CaptionIntent {
  const t = captionBody(caption);
  if (!t) return null;
  const note = isNoteCaption(t);
  const expense = isExpenseCaption(t);
  const both = /(?:cả\s*hai|ghi\s*hết|lưu\s*hết|ghi\s*chi.+ghi\s*chú|ghi\s*chú.+ghi\s*chi)/i.test(t);
  const analyze = /(?:phân\s*tích|đọc\s*(?:giúp|hộ|cho)|xem\s*(?:giúp|hộ|cho)|check|phân\s*loại)/i.test(t);
  if (both || (note && expense)) return "both";
  if (expense) return "expense";
  if (note) return "note";
  if (analyze) return "analyze";
  // "ghi giúp anh với" on a receipt is a save request, not a question.
  if (/(?:^|\s)ghi\b/i.test(t) && !/ghi\s*chú/i.test(t)) return "expense";
  // Generic "giúp a" / "nhờ em" with no ghi/lưu → analyze (no auto-write)
  if (/(?:giúp|hộ\s*a|nhờ\s*em|xem\s*giúp)/i.test(t) && !/\b(?:ghi|lưu)\b/i.test(t)) return "analyze";
  return null;
}

/**
 * Short reply that refers to the receipt already on screen
 * ("ghi tiền giúp anh với"), not a brand-new note or expense with its own amount.
 */
export function receiptFollowUpIntent(text: string): "expense" | "note" | "both" | "skip" | null {
  const t = captionBody(text);
  if (!t || t.length > 160) return null;
  if (/^(?:bỏ\s*qua|thôi|không\s*lưu|hủy|huỷ)[\s!.]*$/i.test(t)) return "skip";
  if (/^(?:cả\s*hai|ghi\s*hết|lưu\s*hết)[\s!.]*$/i.test(t)) return "both";
  if (/^(?:lưu\s*ghi\s*chú|ghi\s*chú)[\s!.]*$/i.test(t)) return "note";
  if (/^(?:ghi\s*tiền|lưu\s*tiền|ghi\s*chi(?:\s*tiêu)?|lưu\s*chi|ghi\s*sổ|ghi\s*giao\s*dịch|ghi\s*(?:luôn|đi)|lưu\s*(?:luôn|đi)|ghi\s*giúp(?:\s+anh|\s+em|\s+a)?(?:\s+với)?)[\s!.]*$/i.test(t)) {
    return "expense";
  }
  if (/^ghi\s*tiền\b/i.test(t) && t.length < 80 && !/\d/.test(t)) return "expense";
  return null;
}

export type BankTxn = {
  amount: number;
  direction: "out" | "in";
  balance: number | null;
  date: string | null;
  time: string | null;
  description: string;
  merchant: string;
  wallet: string;
  ref: string;
  category: string;
};

function parseGroupedAmount(raw: string): number {
  const n = Number(raw.replace(/[.,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function parseBankWhen(text: string): { date: string; time: string } | null {
  const lúc = text.match(/lúc\s+(\d{2})[-/](\d{2})[-/](\d{4})\s+(\d{2}):(\d{2})/i)
    || text.match(/(\d{2})[-/](\d{2})[-/](\d{4})\s+(\d{2}):(\d{2})/);
  if (!lúc) return null;
  const dd = Number(lúc[1]);
  const mm = Number(lúc[2]);
  const yyyy = Number(lúc[3]);
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || yyyy < 2000 || yyyy > 2100) return null;
  return {
    date: `${yyyy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
    time: `${lúc[4]}:${lúc[5]}`,
  };
}

function bankLabel(text: string): { description: string; merchant: string; wallet: string; category: string } {
  const momo = /momo/i.test(text);
  const cashIn = /cash\s*-?\s*in/i.test(text);
  const cashOut = /cash\s*-?\s*out/i.test(text);
  const vcb = /vietcombank|\bvcb\b/i.test(text);
  let description = "Giao dịch ngân hàng";
  let merchant = "";
  if (momo && cashIn) {
    description = "MoMo CashIn";
    merchant = "MoMo";
  } else if (momo && cashOut) {
    description = "MoMo CashOut";
    merchant = "MoMo";
  } else if (momo) {
    description = "MoMo";
    merchant = "MoMo";
  }
  // SMS biến động là của tài khoản bị trừ/cộng. MoMo trong Ref chỉ là đối tác.
  const wallet = vcb ? "vcb" : momo ? "momo" : guessWallet(text);
  return { description, merchant, wallet, category: "Khác" };
}

/**
 * Vietcombank / bank alert:
 * `Số dư TK VCB 1030511647 -35,000 VND lúc 06-12-2026 08:09:32. Số dư 8,788,971 VND.`
 * The signed figure is the transaction. "Số dư 8,788,971" is the balance and must not be booked.
 */
function looksLikeBankAlert(text: string): boolean {
  return /(?:số\s*dư\s*tk|\bvcb\b|vietcombank|biến\s*động\s*số\s*dư|lúc\s+\d{2}[-/]\d{2}[-/]\d{4})/i.test(text)
    && /[+-]\s*\d/.test(text);
}

export function extractBankTxn(text: string): BankTxn | null {
  const t = text.replace(/\u00a0/g, " ").replace(/[−–—]/g, "-").replace(/＋/g, "+");
  if (!looksLikeBankAlert(t)) return null;
  const signed = [...t.matchAll(/([+-])\s*(\d{1,3}(?:[.,]\d{3})+|\d{3,})\s*(?:vnd|đ|d)\b/gi)];
  if (!signed.length) return null;
  const hit = signed[0];
  const amount = parseGroupedAmount(hit[2]);
  if (!amount || amount >= 1e12) return null;

  let balance: number | null = null;
  for (const m of t.matchAll(/số\s*dư\s+(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:vnd|đ|d)\b/gi)) {
    const amtIdx = t.indexOf(m[1], m.index ?? 0);
    const ch = amtIdx > 0 ? t[amtIdx - 1] : "";
    if (ch === "-" || ch === "+") continue;
    const n = parseGroupedAmount(m[1]);
    if (n > 0 && n < 1e12 && n !== amount) balance = n;
  }

  const when = parseBankWhen(t);
  const ref = (t.match(/\bref\s*[:.]?\s*(\S+)/i)?.[1] ?? "").replace(/[.,;]+$/, "");
  const label = bankLabel(t);
  return {
    amount,
    direction: hit[1] === "-" ? "out" : "in",
    balance,
    date: when?.date ?? null,
    time: when?.time ?? null,
    description: label.description,
    merchant: label.merchant,
    wallet: label.wallet,
    ref,
    category: label.category,
  };
}

/** Overlay a parsed bank debit/credit onto a receipt. Số dư never becomes the booked amount. */
export function applyBankTxn<T extends ParsedReceipt>(p: T): T {
  const bank = extractBankTxn(`${p.ocr_text || ""}\n${p.raw || ""}\n${p.description || ""}`);
  if (!bank) return p;
  return {
    ...p,
    kind: bank.direction === "in" ? "topup" : "expense",
    flow: bank.direction,
    amount: bank.amount,
    description: bank.description,
    wallet: bank.wallet || p.wallet,
    merchant: bank.merchant || p.merchant,
    category: p.category && p.category !== "Khác" ? p.category : bank.category,
    note: bank.ref ? `Ref ${bank.ref}` : p.note,
    txn_date: bank.date || p.txn_date,
    txn_time: bank.time || p.txn_time,
    balance: bank.balance,
  };
}

/** Remove trailing "Số dư 8,788,971 VND" so the balance is not picked as a bill total. */
function stripBalanceFigures(text: string): string {
  return text.replace(/số\s*dư\s+(?![+-])(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:vnd|đ|d)?/gi, " ");
}

function extractAmountFromText(text: string): number | null {
  const bank = extractBankTxn(text);
  if (bank) return bank.amount;

  const scan = stripBalanceFigures(text);
  const labeled = scan.match(/(?:tổng\s*tiền|số\s*tiền|thanh\s*toán|amount|đã\s*trừ|thành\s*công)\s*[:：]?\s*([\d.,]+)\s*(?:đ|vnd|d)?/i);
  if (labeled) {
    const n = parseVnd(labeled[1] + "đ") ?? Number(labeled[1].replace(/[.,\s]/g, ""));
    if (n > 0) return Math.round(n);
  }
  const all = [...scan.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(?:đ|vnd|d)\b/gi)];
  let best = 0;
  for (const m of all) {
    const n = parseVnd(m[0]) ?? Number(m[1].replace(/[.,\s]/g, ""));
    if (n > best && n < 1e12) best = n;
  }
  // MoMo often shows amount without đ on big numbers
  if (!best) {
    const bare = [...scan.matchAll(/(?:^|\s)(\d{1,3}(?:[.,]\d{3}){1,4})(?:\s|$)/gm)];
    for (const m of bare) {
      const n = Number(m[1].replace(/[.,\s]/g, ""));
      if (n >= 1000 && n > best && n < 1e12) best = n;
    }
  }
  return best > 0 ? best : null;
}

function looksLikePayment(text: string): boolean {
  if (extractBankTxn(text)) return true;
  return /(?:momo|zalopay|vpbank|vietcombank|\bvcb\b|mb\s*bank|số\s*tiền|tổng\s*tiền|thanh\s*toán|phí\s*giao\s*dịch|mã\s*(?:khách\s*hàng|giao\s*dịch|gd)|nguồn\s*tiền|điện\s*lực|hóa\s*đơn|ví\s*momo|chuyển\s*tiền|đã\s*trừ|giao\s*dịch\s*thành\s*công|số\s*dư\s*tk|cash\s*-?\s*in|biến\s*động)/i.test(text);
}

function guessBillCategory(desc: string, merchant: string): string {
  const d = `${desc} ${merchant}`.toLowerCase();
  if (/điện|evn|điện\s*lực|power|tiền\s*nước|cước|internet|wifi|viettel|vnpt|fpt|học\s*phí|đại\s*học/.test(d)) return "Hóa đơn";
  if (/nước\s*(?:uống|ngọt|suối|khoáng)|trà\s*sữa|cafe|cà\s*phê|(?:^|\s)(?:mua\s+)?nước(?:\s|$)/.test(d)) return "Ăn uống";
  if (/grab|be\b|xăng|taxi/.test(d)) return "Di chuyển";
  if (/phở|cơm|cafe|ăn/.test(d)) return "Ăn uống";
  if (/shopee|lazada|tiki|mua/.test(d)) return "Mua sắm";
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
            + `- category: ưu tiên một trong: ${cats}. Không khớp thì đặt tên danh mục mới ngắn (hệ thống sẽ tạo), đừng ép "Khác" khi nội dung cụ thể.\n`
            + `- wallet gần đúng: ${walletNames}\n`
            + "- expense/transfer/topup nếu có thanh toán/số tiền; note nếu chỉ tài liệu/danh sách; mixed nếu vừa tiền vừa chữ dài.\n"
            + "- amount là VND nguyên hoặc null. Không bịa số không có trong OCR.\n"
            + "- SMS ngân hàng: số có dấu + hoặc - trước VND là số tiền giao dịch (âm = chi tiêu). \"Số dư\" là số dư còn lại, không ghi thành số tiền chi.\n"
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
    const named = cat ? normalizeCategory(cat) : "";
    const guessed = guessBillCategory(String(j.description ?? ""), String(j.merchant ?? "") + " " + ocr);
    const category = named && named !== "Khác" ? named : guessed;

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

  return applyBankTxn(await classifyOcrText(c, ocr, caption));
}

async function savePending(c: Ctx, id: string, data: PendingReceipt) {
  await setS(c, PENDING_PREFIX + id, JSON.stringify(data));
  await setS(c, LATEST_KEY, id);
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
  if ((c.s[LATEST_KEY] ?? "") === id) await delS(c, LATEST_KEY);
}

async function clearLatestPending(c: Ctx) {
  const id = (c.s[LATEST_KEY] ?? "").trim();
  if (id) await clearPending(c, id);
}

async function loadLatestPending(c: Ctx): Promise<(PendingReceipt & { id: string }) | null> {
  const id = (c.s[LATEST_KEY] ?? "").trim();
  if (!id) return null;
  const p = await loadPending(c, id);
  if (!p) {
    await delS(c, LATEST_KEY);
    return null;
  }
  return { ...p, id };
}

function summaryLines(p: ParsedReceipt): string {
  const head =
    p.kind === "note" ? "Em đọc được nội dung ghi chú/tài liệu:"
    : p.kind === "topup" ? "Phân tích giao dịch nạp tiền:"
    : p.kind === "transfer" ? "Phân tích chuyển khoản:"
    : p.kind === "mixed" ? "Phân tích giao dịch + nội dung chữ:"
    : "Phân tích giao dịch:";

  const lines = [head];
  if (p.amount) {
    const sign = p.flow === "out" ? "-" : p.flow === "in" ? "+" : "";
    lines.push(`• Số tiền: ${sign}${fmtVnd(p.amount)}`);
  }
  if (p.balance) lines.push(`• Số dư còn lại: ${fmtVnd(p.balance)} (không ghi sổ)`);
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

  const spendLabel = p.flow === "in" ? "Ghi tiền vào" : "Ghi chi tiêu";
  if (money && noteable) {
    return [
      [
        { text: spendLabel, callback_data: `rx:y:${id}` },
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
      { text: spendLabel, callback_data: `rx:y:${id}` },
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

async function saveAsTopup(
  c: Ctx,
  pending: PendingReceipt | ParsedReceipt & { file_id: number | null },
): Promise<string> {
  if (!(pending.amount && pending.amount > 0)) throw new Error("Chưa đọc được số tiền để ghi nhận");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt");
  const hinted = pending.wallet?.trim();
  const w = await resolveWallet(c, hinted || "vcb", { create: Boolean(hinted) });
  const desc = pending.description || pending.merchant || "Tiền vào";
  const { wallets } = await recordTransfer(c, {
    date: pending.txn_date || undefined,
    to_wallet_id: w.id,
    amount: pending.amount,
    note: [desc, pending.note].filter(Boolean).join(" · ").slice(0, 200),
  });
  const bal = wallets.find((x) => x.id === w.id);
  const when = pending.txn_date ? ` lúc ${pending.txn_date}${pending.txn_time ? " " + pending.txn_time : ""}` : "";
  return `Đã nạp ${fmtVnd(pending.amount)} vào ví ${w.name}: ${desc}${when}.`
    + (w.created ? ` Đã tạo ví mới "${w.name}" (0đ).` : "")
    + (bal ? ` Số dư ${w.name}: ${fmtVnd(bal.current_balance)}.` : "");
}

async function saveAsExpense(
  c: Ctx,
  raw: PendingReceipt | ParsedReceipt & { file_id: number | null },
  categoryOverride?: string,
): Promise<string> {
  const pending = applyBankTxn(raw);
  if (pending.flow === "in") return saveAsTopup(c, pending);
  if (!(pending.amount && pending.amount > 0)) throw new Error("Chưa đọc được số tiền để ghi chi");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt");
  const category = categoryOverride || pending.category;
  const hinted = pending.wallet?.trim();
  const w = await resolveWallet(c, hinted || "momo", { create: Boolean(hinted) });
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
    date: pending.txn_date || undefined,
    time: pending.txn_time || undefined,
  }]);
  const bal = (await listWalletBalances(c)).find((x) => x.id === w.id);
  const when = pending.txn_date ? ` lúc ${pending.txn_date}${pending.txn_time ? " " + pending.txn_time : ""}` : "";
  const acct = pending.balance ? ` Số dư TK sau GD: ${fmtVnd(pending.balance)}.` : "";
  return `Đã ghi ${created?.code ?? "chi tiêu"}: ${desc} ${fmtVnd(pending.amount)} `
    + `(${category}) từ ví ${w.name}${when}.`
    + (w.created ? ` Đã tạo ví mới "${w.name}" (0đ).` : "")
    + (bal ? ` Số dư ${w.name}: ${fmtVnd(bal.current_balance)}.` : "")
    + acct;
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
  if (intent === "note" && noteable && money && parsed.flow !== "out") parsed = { ...parsed, kind: "mixed" };
  if (intent === "expense" && money && parsed.flow === "in") parsed = { ...parsed, kind: "topup" };
  if (intent === "expense" && money && parsed.flow !== "in") parsed = { ...parsed, kind: "expense" };
  if (intent === "both") parsed = { ...parsed, kind: money && noteable ? "mixed" : money ? "expense" : "note" };

  const pendingBase = { ...parsed, file_id: fileId };

  // Caption already states what to do → execute, no confirm buttons.
  if (intent === "note" || intent === "expense" || intent === "both") {
    try {
      const parts: string[] = [];
      // Always include transaction analysis in the reply when money was found
      if (money) parts.push(summaryLines({ ...parsed, kind: parsed.kind === "note" ? "expense" : parsed.kind }));

      const hasAmount = Boolean(parsed.amount && parsed.amount > 0);
      if ((intent === "expense" || intent === "both") && hasAmount) {
        parts.push(await saveAsExpense(c, pendingBase));
      } else if (hasAmount && intent === "note" && parsed.flow !== "out") {
        // User asked note only — still report the analyzed transaction, don't auto-write money
        parts.push("(Chưa ghi sổ chi tiêu — anh bảo ghi chú. Nói \"ghi chi\" nếu muốn lưu giao dịch.)");
      } else if (hasAmount && intent === "note" && parsed.flow === "out") {
        // Bank debit is chi tiêu, even when the only button used to be "Lưu ghi chú".
        parts.push(await saveAsExpense(c, pendingBase));
      }

      if (intent === "both" && noteable) {
        parts.push(await saveAsNote(c, pendingBase));
      } else if (intent === "note" && noteable && parsed.flow !== "out") {
        parts.push(await saveAsNote(c, pendingBase));
      } else if (intent === "expense" && !hasAmount && noteable) {
        if (/số\s*dư/i.test(parsed.ocr_text)) {
          await clearLatestPending(c);
          await sendTgText(
            c,
            owner,
            "Em thấy số dư tài khoản nhưng chưa thấy số tiền giao dịch (dòng có dấu + hoặc -). Số dư không được ghi thành chi tiêu. Anh gửi giúp ảnh có dòng trừ hoặc cộng tiền.",
            "system",
          );
          return true;
        }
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
      await clearLatestPending(c);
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
    const fixed = applyBankTxn(pending);
    const parts: string[] = [];
    if (act === "y" || act === "b" || act === "a") {
      parts.push(await saveAsExpense(c, fixed, act === "b" ? "Hóa đơn" : undefined));
    }
    if (act === "o" || act === "a") {
      parts.push(await saveAsNote(c, fixed));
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

async function replySaved(c: Ctx, owner: string, fact: string) {
  const reply = await aiCommandReply(
    c,
    "Anh vừa bảo ghi, không cần hỏi lại. Em đã ghi sổ. Kết quả thật:\n"
      + fact
      + "\nBáo ngắn gọn đúng giọng Reze. Không hỏi xác nhận và không nhắc nút.",
    fact,
  );
  await sendTgText(c, owner, reply, "ai");
}

/**
 * Text after a receipt ("ghi tiền giúp anh với") or a reply to a bank SMS.
 * Saves immediately. Does not ask for a button.
 */
export async function handleReceiptFollowUp(
  c: Ctx,
  owner: string,
  text: string,
  quoted = "",
): Promise<boolean> {
  const act = receiptFollowUpIntent(text);
  if (!act) return false;

  const pending = await loadLatestPending(c);
  if (pending) {
    if (act === "skip") {
      await clearPending(c, pending.id);
      await sendTgText(c, owner, "Đã bỏ qua, không lưu.", "system");
      return true;
    }
    const fixed = applyBankTxn(pending);
    try {
      const parts: string[] = [];
      const hasAmount = Boolean(fixed.amount && fixed.amount > 0);
      const wantMoney = act === "expense" || act === "both" || (act === "note" && fixed.flow === "out");
      if (wantMoney && hasAmount) parts.push(await saveAsExpense(c, fixed));
      else if ((act === "expense" || act === "both") && !hasAmount) {
        await sendTgText(
          c,
          owner,
          "Em chưa tách được số tiền giao dịch (dòng có dấu + hoặc -). Số dư tài khoản không được ghi thành chi tiêu.",
          "system",
        );
        return true;
      }
      if (act === "both" && hasUsableNote(fixed)) parts.push(await saveAsNote(c, fixed));
      else if (act === "note" && fixed.flow !== "out" && hasUsableNote(fixed)) parts.push(await saveAsNote(c, fixed));
      if (!parts.length) return false;
      await clearPending(c, pending.id);
      await replySaved(c, owner, parts.join("\n"));
      return true;
    } catch (e) {
      console.error("receipt follow", e);
      await sendTgText(c, owner, (e as Error).message || "Lỗi ghi sổ", "system");
      return true;
    }
  }

  if (act === "skip" || act === "note") return false;
  const bank = quoted ? extractBankTxn(quoted) : null;
  if (!bank) return false;
  try {
    const synthetic = applyBankTxn({
      kind: bank.direction === "in" ? "topup" as const : "expense" as const,
      amount: bank.amount,
      description: bank.description,
      category: bank.category,
      wallet: bank.wallet,
      merchant: bank.merchant,
      note: bank.ref ? `Ref ${bank.ref}` : "",
      ocr_text: quoted,
      raw: quoted,
      flow: bank.direction,
      txn_date: bank.date || undefined,
      txn_time: bank.time || undefined,
      balance: bank.balance,
    });
    const fact = await saveAsExpense(c, { ...synthetic, file_id: null });
    await replySaved(c, owner, fact);
    return true;
  } catch (e) {
    console.error("receipt reply", e);
    await sendTgText(c, owner, (e as Error).message || "Lỗi ghi sổ", "system");
    return true;
  }
}
