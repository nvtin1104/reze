import { Ctx, getS } from "../config";
import { looksLikeReminder } from "../todoActions";
import { parseVnd } from "./types";

const AMOUNT_RE =
  /\d+(?:[.,]\d+)?\s*(?:k|tr|triệu|trieu|củ|cu|nghìn|nghin|ngàn|ngan|cành|canh|đ|d|vnd)\b|\d{1,3}(?:[.,]\d{3})+\s*(?:đ|d|vnd)?\b/i;

const QUESTION_RE = /(\?|bao\s*nhiêu|thế\s*nào|như\s*thế\s*nào|sao\s*$|chi\s+bao|tiêu\s+bao|tốn\s+bao)/i;

const TRANSFER_RE =
  /\b(nạp|chuyển\s*(?:khoản|ví|tiền)?|rút\s*(?:tiền|ra)?|nhận\s*lương|được\s*(?:thưởng|cho)|trả\s*nợ|top\s*up)\b/i;

const EXPENSE_HINT_RE =
  /\b(ghi\s*chi|chi\s*tiêu|mua|ăn|uống|thanh\s*toán|đổ\s*xăng|trả\s+tiền|bill|hóa\s*đơn)\b/i;

const WALLET_PREFIX_RE = /^[^:]{2,20}:\s*.+/;

/** Slash aliases that belong to the life finance module. */
export function lifeCommandOf(cmd: string): "expense" | "transfer" | "wallet" | "stats" | null {
  if (/^(chi|spend|expense)$/i.test(cmd)) return "expense";
  if (/^(nap|nạp|transfer|topup)$/i.test(cmd)) return "transfer";
  if (/^(vi|wallet)$/i.test(cmd)) return "wallet";
  if (/^(thongke|thốngkê|stats)$/i.test(cmd)) return "stats";
  return null;
}

export function lifeEnabled(c: Ctx): boolean {
  return getS(c, "life_enabled") !== "0";
}

/** Natural-language spend logging (not a finance Q&A). */
export function looksLikeExpenseWrite(text: string): boolean {
  const t = text.trim();
  if (!t || QUESTION_RE.test(t)) return false;
  if (TRANSFER_RE.test(t)) return false;
  if (looksLikeReminder(t)) return false;
  if (WALLET_PREFIX_RE.test(t) && AMOUNT_RE.test(t)) return true;
  if (AMOUNT_RE.test(t) && (EXPENSE_HINT_RE.test(t) || /[a-zà-ỹ]{2,}/i.test(t))) return true;
  // Bare "45k cafe" style
  if (AMOUNT_RE.test(t) && t.length <= 80 && !/^(xem|cho\s*xem|liệt\s*kê)/i.test(t)) {
    const m = t.match(AMOUNT_RE);
    if (m && parseVnd(m[0].trim()) !== null) return true;
  }
  return false;
}

export function looksLikeTransferWrite(text: string): boolean {
  const t = text.trim();
  if (!t || QUESTION_RE.test(t)) return false;
  return TRANSFER_RE.test(t) && AMOUNT_RE.test(t);
}
