// Reading the text of a receipt, a bank alert or a caption. Pure text functions (no DB, no AI).

import { findAmount, normalizeCategory, parseVnd } from "../life/types";
import { foldVn } from "./typo";
import { cleanOcrOutput } from "./vision";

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
export function extractAmountFromText(text: string): { value: number; sure: boolean } | null {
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

export function looksLikePayment(text: string): boolean {
  if (extractBankTxn(text)) return true;
  return /(?:momo|zalopay|vpbank|vietcombank|\bvcb\b|mb\s*bank|số\s*tiền|tổng\s*tiền|thanh\s*toán|phí\s*giao\s*dịch|mã\s*(?:khách\s*hàng|giao\s*dịch|gd)|nguồn\s*tiền|điện\s*lực|hóa\s*đơn|ví\s*momo|chuyển\s*tiền|đã\s*trừ|giao\s*dịch\s*thành\s*công|số\s*dư\s*tk|cash\s*-?\s*in|biến\s*động)/i.test(text);
}

export function guessBillCategory(desc: string, merchant: string): string {
  const d = `${desc} ${merchant}`.toLowerCase();
  if (/điện|evn|điện\s*lực|power|tiền\s*nước|cước|internet|wifi|viettel|vnpt|fpt|học\s*phí|đại\s*học/.test(d)) return "Hóa đơn";
  if (/nước\s*(?:uống|ngọt|suối|khoáng)|trà\s*sữa|cafe|cà\s*phê|(?:^|\s)(?:mua\s+)?nước(?:\s|$)/.test(d)) return "Ăn uống";
  if (/grab|be\b|xăng|taxi/.test(d)) return "Di chuyển";
  if (/phở|cơm|cafe|ăn/.test(d)) return "Ăn uống";
  if (/shopee|lazada|tiki|mua/.test(d)) return "Mua sắm";
  return "Khác";
}

export function firstTitleLine(ocr: string): string {
  return ocr.split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).find((l) => l.length >= 2 && !isBadOcr(l)) || "Từ ảnh";
}

export function guessWallet(ocr: string): string {
  if (/momo/i.test(ocr)) return "momo";
  if (/zalopay/i.test(ocr)) return "zalopay";
  if (/tiền\s*mặt|cash/i.test(ocr)) return "tiền mặt";
  if (/vietcombank|vcb|mb\s*bank|vpbank|techcombank|bidv|agribank|ngân\s*hàng/i.test(ocr)) return "ngân hàng";
  return "";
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
