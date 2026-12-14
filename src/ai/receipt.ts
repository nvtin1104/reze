import { Ctx, delS, getS, setS, takeS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, findAmount, fmtVnd, normalizeCategory, parseVnd } from "../life/types";
import { listWalletBalances, matchWallet, recordTransfer, resolveWallet } from "../life/wallets";
import { createNote, noteTitle } from "../notes";
import { editCard, InlineKeyboard, sendTgText } from "../telegram";
import { now, randomToken } from "../utils";
import { pendingActionSince } from "./actions";
import { sayResult } from "./chat";
import { modelFor } from "./models";
import { aiParseNote } from "./parse";
import { foldVn } from "./typo";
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
  /** Amount comes from a bank +/- line or a labeled total, or OCR and AI agree on it. */
  sure?: boolean;
  /** The owner corrected amount/direction by message: don't re-read them from the bank line. */
  manual?: boolean;
};

/** Explicit request from caption — skip confirm and execute. */
export type CaptionIntent = "note" | "expense" | "both" | "analyze" | null;

type PendingReceipt = ParsedReceipt & {
  exp: number;
  file_id: number | null;
  /** When the card was shown (seconds). */
  ts?: number;
  /** Telegram message id of the card, so a correction can edit it in place. */
  card_msg?: number;
  /** "money": the note is already saved, the card only offers booking the money. */
  only?: "money";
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
export function receiptFollowUpIntent(text: string): "expense" | "note" | "both" | "skip" | "confirm" | null {
  const t = captionBody(text);
  if (!t || t.length > 160) return null;
  // Compare without diacritics so "ghi giùm", "ghi gium", "lưu đi" all land the same way.
  const f = foldVn(t).replace(/[!.,?~]+/g, " ").replace(/\s+/g, " ").trim();
  const tail = "(?:\\s+(?:di|luon|lien|giup|gium|ho|voi|nha|nhe|nhen|em|anh|a|cho|minh|nay|do))*";
  const yes = "(?:(?:u+|uh|um+|ok|oke|okay|duoc(?:\\s+roi)?|co|vang|da|roi)\\s+)?";
  if (new RegExp(`^${yes}(?:bo\\s+qua|thoi|khong\\s+(?:luu|ghi|can)|huy|khong|ko|k)${tail}$`).test(f)) return "skip";
  if (new RegExp(`^${yes}(?:ca\\s+(?:hai|2)|ghi\\s+het|luu\\s+het)${tail}$`).test(f)) return "both";
  if (new RegExp(`^${yes}(?:luu\\s+(?:lai\\s+)?)?ghi\\s+chu${tail}$`).test(f)) return "note";
  if (new RegExp(`^${yes}(?:ghi|luu)(?:\\s+(?:tien|chi(?:\\s+tieu)?|so|giao\\s+dich|lai|vao|bill|khoan\\s+nay|cai\\s+nay))?${tail}$`).test(f)) {
    return "expense";
  }
  if (/^ghi\s+tien\b/.test(f) && f.length < 80 && !/\d/.test(f)) return "expense";
  if (/^(?:u+|uh|um+|ok|oke|okay|duoc(?:\s+roi)?|co|vang|da|dung\s+roi|chuan|xac\s+nhan|yes)(?:\s+(?:em|anh|a|nha|di))*$/.test(f)) return "confirm";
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
  if (p.manual) return p;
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
    sure: true,
  };
}

/** Remove trailing "Số dư 8,788,971 VND" so the balance is not picked as a bill total. */
function stripBalanceFigures(text: string): string {
  return text.replace(/số\s*dư\s+(?![+-])(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:vnd|đ|d)?/gi, " ");
}

/**
 * Amount on a bill / payment screen. `sure` is true for a bank +/- line or a labeled total;
 * a "largest number on the page" guess is not sure and is never saved without asking.
 */
function extractAmountFromText(text: string): { value: number; sure: boolean } | null {
  const bank = extractBankTxn(text);
  if (bank) return { value: bank.amount, sure: true };

  const scan = stripBalanceFigures(text);
  const labeled = scan.match(/(?:tổng\s*(?:tiền|cộng|thanh\s*toán)|số\s*tiền|thanh\s*toán|amount|total|đã\s*trừ|thành\s*công)\s*[:：]?\s*([\d.,]+)\s*(?:đ|vnd|d)?/i);
  if (labeled) {
    const n = parseVnd(labeled[1] + "đ") ?? Number(labeled[1].replace(/[.,\s]/g, ""));
    if (n > 0) return { value: Math.round(n), sure: true };
  }
  const guess = largestAmount(scan);
  return guess ? { value: guess, sure: false } : null;
}

function largestAmount(scan: string): number | null {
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
  const hint = extractAmountFromText(ocr);
  const amountHint = hint?.value ?? null;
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
    sure: Boolean(hint?.sure),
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
      // A labeled total stays sure only if the AI kept it; a page-wide guess becomes sure when the AI agrees.
      sure: Boolean(amount && hint && amount === hint.value),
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
  // Expired cards would otherwise pile up in settings forever.
  await c.env.DB.prepare("DELETE FROM settings WHERE key LIKE ? AND json_valid(value) AND json_extract(value,'$.exp') < ?")
    .bind(PENDING_PREFIX + "%", now()).run().catch((e) => console.error("prune pending", e));
  await setS(c, PENDING_PREFIX + id, JSON.stringify({ ...data, ts: data.ts ?? now() }));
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

/** Claim a card atomically: of two taps (or a tap and an "ok"), only one gets it and writes. */
async function takePending(c: Ctx, id: string): Promise<PendingReceipt | null> {
  const raw = await takeS(c, PENDING_PREFIX + id);
  if ((c.s[LATEST_KEY] ?? "") === id) await delS(c, LATEST_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingReceipt;
    return p && p.exp >= now() ? p : null;
  } catch {
    return null;
  }
}

/** Put a claimed card back when saving failed, so the user can try again. */
async function restorePending(c: Ctx, id: string, p: PendingReceipt) {
  await setS(c, PENDING_PREFIX + id, JSON.stringify(p));
  await setS(c, LATEST_KEY, id);
}

async function clearLatestPending(c: Ctx) {
  const id = (c.s[LATEST_KEY] ?? "").trim();
  if (!id) return;
  await delS(c, PENDING_PREFIX + id);
  await delS(c, LATEST_KEY);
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

/** When the newest image card was shown (seconds), or 0 when none is waiting. */
export async function pendingReceiptSince(c: Ctx): Promise<number> {
  const p = await loadLatestPending(c);
  return p ? p.ts ?? p.exp - PENDING_TTL_SEC : 0;
}

function walletLabel(c: Ctx, p: ParsedReceipt): string {
  return p.wallet?.trim() || getS(c, "life_default_wallet").trim() || "Tiền mặt";
}

/** Compact detail block of a card. */
function cardDetails(c: Ctx, p: ParsedReceipt): string {
  const lines: string[] = [];
  if (p.amount) {
    const sign = p.flow === "out" ? "-" : p.flow === "in" ? "+" : "";
    const what = p.flow === "in" ? "tiền vào" : p.category || "Khác";
    lines.push(`${sign}${fmtVnd(p.amount)} · ${what} · ví ${walletLabel(c, p)}`);
  }
  const label = [p.description, p.merchant && p.merchant !== p.description ? p.merchant : ""].filter(Boolean).join(" · ");
  if (label) lines.push(label);
  if (p.txn_date) lines.push(`${p.txn_date}${p.txn_time ? " " + p.txn_time : ""}`);
  if (p.ocr_text && (p.kind === "note" || p.kind === "mixed" || !p.amount)) {
    const preview = p.ocr_text.replace(/\s+/g, " ").slice(0, 220);
    lines.push(`"${preview}${p.ocr_text.length > 220 ? "…" : ""}"`);
  }
  return lines.join("\n");
}

function cardText(c: Ctx, p: ParsedReceipt, lead: string): string {
  return `${lead}\n\n${cardDetails(c, p)}\n\nSai chỗ nào anh cứ nhắn em sửa nha.`;
}

/** What the card says, for the AI to turn into one opening line. */
function cardFacts(c: Ctx, p: ParsedReceipt): string {
  const parts: string[] = [];
  if (p.amount) {
    parts.push(`${p.flow === "in" ? "Khoản tiền vào" : "Khoản chi"} ${fmtVnd(p.amount)}`
      + (p.description ? ` (${p.description})` : "") + `, ví ${walletLabel(c, p)}.`);
    if (!p.sure) parts.push("Số tiền này em đọc chưa chắc, nhờ anh xem lại.");
  }
  if (hasUsableNote(p) && (p.kind === "note" || p.kind === "mixed" || !p.amount)) parts.push("Ảnh có nội dung chữ có thể lưu thành ghi chú.");
  return parts.join(" ");
}

function hasUsableNote(p: ParsedReceipt): boolean {
  return !isBadOcr(p.ocr_text) && p.ocr_text.trim().length >= 12;
}

function buildKeyboard(id: string, p: PendingReceipt | ParsedReceipt): InlineKeyboard {
  const money = Boolean(p.amount && p.amount > 0);
  const noteable = hasUsableNote(p);
  const spendLabel = p.flow === "in" ? "Ghi tiền vào" : "Ghi chi tiêu";
  if ((p as PendingReceipt).only === "money") {
    return [[
      { text: `${spendLabel} luôn`, callback_data: `rx:y:${id}` },
      { text: "Thôi", callback_data: `rx:n:${id}` },
    ]];
  }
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
    if (p.flow !== "in" && p.category !== "Hóa đơn" && /hóa đơn|điện|nước|học/i.test(p.category + p.description + p.merchant)) {
      rows.push([{ text: "Ghi (Hóa đơn)", callback_data: `rx:b:${id}` }]);
    }
    return rows;
  }
  return [[
    { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
    { text: "Bỏ qua", callback_data: `rx:n:${id}` },
  ]];
}

/** Show (or refresh) the confirm card for a parsed image. */
async function showCard(c: Ctx, owner: string, p: PendingReceipt, lead: string) {
  const id = randomToken(8);
  await savePending(c, id, p);
  const sent = await sendTgText(c, owner, cardText(c, p, lead), "ai", buildKeyboard(id, p));
  if (sent.tg_message_id) await setS(c, PENDING_PREFIX + id, JSON.stringify({ ...p, ts: p.ts ?? now(), card_msg: sent.tg_message_id }));
}

async function saveAsNote(c: Ctx, pending: PendingReceipt | ParsedReceipt & { file_id: number | null }): Promise<string> {
  const body = (pending.ocr_text || "").trim();
  if (isBadOcr(body)) throw new Error("Em chưa đọc được chữ trong ảnh nên chưa lưu ghi chú được anh ạ.");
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
  return `Lưu vào ghi chú "${noteTitle(n.title, n.body)}"` + (n.kind === "checklist" ? " (dạng checklist)" : "") + " rồi nha.";
}

function whenText(p: ParsedReceipt): string {
  return p.txn_date ? `, lúc ${p.txn_date}${p.txn_time ? " " + p.txn_time : ""}` : "";
}

async function saveAsTopup(
  c: Ctx,
  pending: PendingReceipt | ParsedReceipt & { file_id: number | null },
): Promise<string> {
  if (!(pending.amount && pending.amount > 0)) throw new Error("Em chưa đọc được số tiền nên chưa ghi được anh ạ.");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt nên em chưa ghi được.");
  const hinted = pending.wallet?.trim();
  // No wallet named → the owner's default wallet, never a guessed bank.
  const w = await resolveWallet(c, hinted || undefined, { create: Boolean(hinted) });
  const desc = pending.description || pending.merchant || "Tiền vào";
  const { wallets } = await recordTransfer(c, {
    date: pending.txn_date || undefined,
    to_wallet_id: w.id,
    amount: pending.amount,
    note: [desc, pending.note].filter(Boolean).join(" · ").slice(0, 200),
  });
  const bal = wallets.find((x) => x.id === w.id);
  return `Ghi rồi nha: tiền vào ${fmtVnd(pending.amount)} (${desc}), ví ${w.name}${whenText(pending)}.`
    + (w.created ? ` Em tạo luôn ví mới "${w.name}".` : "")
    + (bal ? ` Số dư ví ${w.name} còn ${fmtVnd(bal.current_balance)}.` : "");
}

async function saveAsExpense(
  c: Ctx,
  raw: PendingReceipt | ParsedReceipt & { file_id: number | null },
  categoryOverride?: string,
): Promise<string> {
  const pending = applyBankTxn(raw);
  if (pending.flow === "in") return saveAsTopup(c, pending);
  if (!(pending.amount && pending.amount > 0)) throw new Error("Em chưa đọc được số tiền nên chưa ghi được anh ạ.");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt nên em chưa ghi được.");
  const category = categoryOverride || pending.category;
  const hinted = pending.wallet?.trim();
  const w = await resolveWallet(c, hinted || undefined, { create: Boolean(hinted) });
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
  return `Ghi rồi nha: ${desc} ${fmtVnd(pending.amount)} (${category}), ví ${w.name}${whenText(pending)}.`
    + (created?.code ? ` Mã ${created.code}.` : "")
    + (w.created ? ` Em tạo luôn ví mới "${w.name}".` : "")
    + (bal ? ` Số dư ví ${w.name} còn ${fmtVnd(bal.current_balance)}.` : "");
}

/**
 * Analyze an image.
 * - Caption "ghi chú": save the note; money in the image is only offered with a button.
 * - Caption "ghi" / "ghi chi" / "lưu bill": book the money right away when the amount is sure,
 *   otherwise show the card. Nothing to book → save as a note.
 * - Analyze or no caption: show the card.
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
        "Em chưa đọc ra chữ trong ảnh này anh ơi. Anh chụp lại rõ hơn, hoặc gõ nội dung giúp em nha.",
        "system",
      );
      return true;
    }
    return false;
  }

  if (!money) parsed = { ...parsed, kind: "note" };
  else if (noteable && parsed.kind === "note") parsed = { ...parsed, kind: "mixed" };
  const base: PendingReceipt = { ...parsed, file_id: fileId, exp: now() + PENDING_TTL_SEC };

  try {
    // "ghi chú": the note is what was asked for. Money is offered, never booked on its own.
    if (intent === "note" && noteable) {
      const saved = await saveAsNote(c, base);
      if (money) {
        const lead = await sayResult(
          c,
          "ask",
          `${saved}\nTrong ảnh còn ${parsed.flow === "in" ? "khoản tiền vào" : "khoản chi"} ${fmtVnd(parsed.amount!)}`
            + `${parsed.description ? ` (${parsed.description})` : ""} em chưa ghi sổ. Hỏi anh có muốn ghi luôn không.`,
          `${saved} Trong ảnh còn khoản ${fmtVnd(parsed.amount!)}, anh muốn em ghi sổ luôn không?`,
        );
        await showCard(c, owner, { ...base, only: "money" }, lead);
      } else {
        await clearLatestPending(c);
        await sendTgText(c, owner, await sayResult(c, "done", saved, saved), "ai");
      }
      return true;
    }

    const wantMoney = intent === "expense" || intent === "both";
    if (wantMoney && money && parsed.sure) {
      const parts = [await saveAsExpense(c, base)];
      if (intent === "both" && noteable) parts.push(await saveAsNote(c, base));
      const fact = parts.join("\n");
      await clearLatestPending(c);
      await sendTgText(c, owner, await sayResult(c, "done", fact, fact), "ai");
      return true;
    }

    if (wantMoney && !money && noteable) {
      if (intent === "expense" && /số\s*dư/i.test(parsed.ocr_text)) {
        await clearLatestPending(c);
        await sendTgText(
          c,
          owner,
          "Em chỉ thấy số dư tài khoản, chưa thấy dòng trừ hay cộng tiền nên chưa ghi được. Anh gửi giúp em ảnh có dòng đó nha.",
          "system",
        );
        return true;
      }
      // Nothing to book: keep what the image says as a note.
      const saved = await saveAsNote(c, base);
      const fact = `Ảnh không có số tiền nào để ghi sổ. ${saved}`;
      await clearLatestPending(c);
      await sendTgText(c, owner, await sayResult(c, "done", fact, `Ảnh này không có số tiền nên em ${saved.charAt(0).toLowerCase()}${saved.slice(1)}`), "ai");
      return true;
    }
  } catch (e) {
    console.error("receipt auto", e);
    await sendTgText(c, owner, (e as Error).message || "Em xử lý ảnh bị lỗi rồi, anh gửi lại giúp em nha.", "system");
    return true;
  }

  // Analyze, no caption, or an amount that is not sure: show the card and wait.
  const facts = cardFacts(c, parsed);
  const fallback = !money ? "Em đọc được nội dung này, anh muốn lưu thành ghi chú không?"
    : parsed.sure ? "Em đọc được giao dịch này nè, anh muốn ghi sổ không?"
    : "Em đọc được giao dịch này nhưng số tiền chưa chắc lắm, anh xem lại giúp em nha.";
  const lead = await sayResult(c, "ask", facts, fallback);
  await showCard(c, owner, base, lead);
  return true;
}

/** Inline buttons `rx:<y|n|b|o|a>:<id>`. */
export async function handleReceiptCallback(
  c: Ctx,
  act: string,
  id: string,
  msg?: { chat_id: number; message_id: number },
  answer: (toast: string) => Promise<void> = async () => {},
): Promise<string> {
  const pending = await takePending(c, id);
  if (!pending) {
    await answer("Cái này em xử lý rồi nha");
    await editCard(c, msg, "Cái này em xử lý rồi, hoặc thẻ đã quá hạn rồi anh.");
    return "Đã xử lý";
  }

  if (act === "n") {
    await answer("Đã bỏ qua");
    await editCard(c, msg, await sayResult(c, "done", "Anh bảo bỏ qua ảnh này, em không lưu gì.", "Ừ, em bỏ qua, không lưu gì nha."));
    return "Đã bỏ qua";
  }
  if (!["y", "b", "o", "a"].includes(act)) {
    await restorePending(c, id, pending);
    return "Không hợp lệ";
  }

  await answer(act === "o" ? "Em lưu ghi chú đây" : "Em ghi đây");
  try {
    const fixed = applyBankTxn(pending);
    const parts: string[] = [];
    if (act === "y" || act === "b" || act === "a") parts.push(await saveAsExpense(c, fixed, act === "b" ? "Hóa đơn" : undefined));
    if (act === "o" || act === "a") parts.push(await saveAsNote(c, fixed));
    const fact = parts.join("\n");
    await editCard(c, msg, await sayResult(c, "done", fact, fact));
    return "Xong";
  } catch (e) {
    console.error("receipt confirm", e);
    await restorePending(c, id, pending);
    const why = (e as Error).message || "Em lưu bị lỗi rồi, anh thử bấm lại nha.";
    if (msg) await sendTgText(c, String(msg.chat_id), why, "system").catch(() => {});
    return "Chưa lưu được";
  }
}

/**
 * Text after a card ("ghi giùm em", "ok", "thôi") or a reply to a bank SMS.
 * Saves right away; the card is claimed first so it can't be saved twice.
 */
export async function handleReceiptFollowUp(
  c: Ctx,
  owner: string,
  text: string,
  quoted = "",
): Promise<boolean> {
  const act = receiptFollowUpIntent(text);
  if (!act) return false;

  const latest = await loadLatestPending(c);
  if (latest) {
    // A bare "ok" / "thôi" belongs to whichever question was asked last.
    if ((act === "confirm" || act === "skip") && (await pendingActionSince(c)) > (latest.ts ?? 0)) return false;
    const pending = await takePending(c, latest.id);
    if (!pending) return false;
    const card = pending.card_msg ? { chat_id: owner, message_id: pending.card_msg } : undefined;

    if (act === "skip") {
      await editCard(c, card, "Đã bỏ qua, không lưu.");
      await sendTgText(c, owner, await sayResult(c, "done", "Anh bảo bỏ qua ảnh vừa rồi, em không lưu gì.", "Ừ, em bỏ qua, không lưu gì nha."), "ai");
      return true;
    }

    const fixed = applyBankTxn(pending);
    const hasAmount = Boolean(fixed.amount && fixed.amount > 0);
    const want =
      act === "confirm" ? (hasAmount ? "expense" : "note")
      : act === "note" && pending.only === "money" ? "expense"
      : act;
    try {
      const parts: string[] = [];
      if ((want === "expense" || want === "both") && !hasAmount) {
        await restorePending(c, latest.id, pending);
        await sendTgText(c, owner, "Em chưa tách được số tiền trong ảnh này. Anh nhắn số tiền (ví dụ 45k) là em sửa vào thẻ rồi ghi nha.", "system");
        return true;
      }
      if (want === "expense" || want === "both") parts.push(await saveAsExpense(c, fixed));
      if ((want === "note" || want === "both") && pending.only !== "money" && hasUsableNote(fixed)) parts.push(await saveAsNote(c, fixed));
      if (!parts.length) {
        await restorePending(c, latest.id, pending);
        return false;
      }
      const fact = parts.join("\n");
      await editCard(c, card, fact);
      await sendTgText(c, owner, await sayResult(c, "done", fact, fact), "ai");
      return true;
    } catch (e) {
      console.error("receipt follow", e);
      await restorePending(c, latest.id, pending);
      await sendTgText(c, owner, (e as Error).message || "Em ghi bị lỗi rồi, anh thử lại giúp em nha.", "system");
      return true;
    }
  }

  if (act !== "expense" && act !== "both") return false;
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
    await sendTgText(c, owner, await sayResult(c, "done", fact, fact), "ai");
    return true;
  } catch (e) {
    console.error("receipt reply", e);
    await sendTgText(c, owner, (e as Error).message || "Em ghi bị lỗi rồi, anh thử lại giúp em nha.", "system");
    return true;
  }
}

export type ReceiptEdit = {
  amount?: number;
  wallet?: string;
  category?: string;
  description?: string;
  flow?: "in" | "out";
};

const EDIT_LEAD = /^(?:sửa|sua|đổi|doi|chỉnh|chinh)(?:\s+(?:lại|lai))?\s+/i;
const EDIT_TAIL = /(?:\s+(?:nha|nhé|nhe|em|anh|ạ|a|đi|di|giúp|giup|giùm|gium|với|voi))+[\s!.]*$/i;

/**
 * Read a short correction for the open card: "50k", "sửa thành 120k", "ví tiền mặt",
 * "trả bằng momo", "danh mục ăn uống", "mô tả phở bò", "tiền vào". Returns null when it is not one.
 * `walletNames` lets a bare wallet name ("momo") count.
 */
export function parseReceiptEdit(text: string, walletNames: string[] = []): ReceiptEdit | null {
  const t = text.trim().replace(EDIT_TAIL, "").replace(EDIT_LEAD, "").trim();
  if (!t || t.length > 60) return null;
  const f = foldVn(t);

  if (/^(?:(?:day\s+)?la\s+)?(?:tien\s+vao|nhan\s+tien|duoc\s+chuyen)$/.test(f)) return { flow: "in" };
  if (/^(?:(?:day\s+)?la\s+)?(?:chi(?:\s+tieu)?|tien\s+ra)$/.test(f)) return { flow: "out" };

  const amt = t.match(/^(?:(?:số\s*tiền|so\s*tien|tiền|tien)\s+)?(?:(?:thành|thanh|là|la)\s+)?(.+)$/i);
  if (amt) {
    const found = findAmount(amt[1], { bareMeansK: true });
    if (found && !amt[1].replace(found.token, "").trim()) return { amount: found.value };
  }

  const cat = t.match(/^(?:danh\s*mục|danh\s*muc|mục|muc|loại|loai)\s+(?:(?:là|la|thành|thanh)\s+)?(.+)$/i);
  if (cat) return { category: normalizeCategory(cat[1]) };

  const desc = t.match(/^(?:mô\s*tả|mo\s*ta|nội\s*dung|noi\s*dung)\s*[:：]?\s*(?:(?:là|la)\s+)?(.+)$/i);
  if (desc) return { description: desc[1].trim().slice(0, 200) };

  const wal = t.match(/^(?:(?:trả|tra|thanh\s*toán|thanh\s*toan)\s+)?(?:bằng|bang|từ|tu|qua)?\s*(?:ví|vi)\s+(.+)$|^(?:trả|tra|thanh\s*toán|thanh\s*toan)?\s*(?:bằng|bang)\s+(?:ví\s+|vi\s+)?(.+)$/i);
  if (wal) return { wallet: (wal[1] ?? wal[2]).trim() };
  const bare = walletNames.find((n) => foldVn(n) === f);
  if (bare) return { wallet: bare };
  return null;
}

/** A correction message while a card is open: update the card in place and keep waiting for the tap. */
export async function handleReceiptEdit(c: Ctx, owner: string, text: string): Promise<boolean> {
  const latest = await loadLatestPending(c);
  if (!latest) return false;
  const wallets = await listWalletBalances(c).catch(() => []);
  const edit = parseReceiptEdit(text, wallets.map((w) => w.name));
  if (!edit) return false;

  const { id, ...pending } = latest;
  const next: PendingReceipt = { ...pending, exp: now() + PENDING_TTL_SEC };
  const said: string[] = [];
  if (edit.amount) {
    next.amount = edit.amount;
    next.sure = true;
    if (next.kind === "note") next.kind = "mixed";
    said.push(`số tiền ${fmtVnd(edit.amount)}`);
  }
  if (edit.wallet) {
    const known = wallets.length ? matchWallet(wallets, edit.wallet) : null;
    next.wallet = known?.name ?? edit.wallet;
    said.push(`ví ${next.wallet}${known ? "" : " (ví mới)"}`);
  }
  if (edit.category) {
    next.category = edit.category;
    said.push(`danh mục ${edit.category}`);
  }
  if (edit.description) {
    next.description = edit.description;
    said.push(`mô tả "${edit.description}"`);
  }
  if (edit.flow) {
    next.flow = edit.flow;
    next.kind = edit.flow === "in" ? "topup" : "expense";
    said.push(edit.flow === "in" ? "tiền vào" : "khoản chi");
  }
  // The bank line was already applied when the image was read; re-applying it on save
  // would undo what the owner just typed (amount, wallet, direction).
  next.manual = true;

  await setS(c, PENDING_PREFIX + id, JSON.stringify(next));
  const lead = `Em sửa thành ${said.join(", ")} rồi nè, anh xem đúng chưa:`;
  if (next.card_msg) {
    await editCard(c, { chat_id: owner, message_id: next.card_msg }, cardText(c, next, lead), buildKeyboard(id, next));
    await sendTgText(c, owner, `Sửa rồi nha (${said.join(", ")}). Anh bấm nút trên thẻ, hoặc nhắn "ghi đi" là em lưu.`, "system");
  } else {
    await clearLatestPending(c);
    await showCard(c, owner, next, lead);
  }
  return true;
}
