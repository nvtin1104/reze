import { Ctx, tzOffset } from "../config";
import { now } from "../utils";

export const EXPENSE_CATEGORIES = [
  "Ăn uống",
  "Đi chợ",
  "Di chuyển",
  "Nhà ở",
  "Hóa đơn",
  "Mua sắm",
  "Sức khỏe",
  "Giải trí",
  "Học tập",
  "Công việc",
  "Gia đình & Quà",
  "Trả nợ",
  "Khác",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type WalletBalance = {
  id: number;
  name: string;
  is_debt: number;
  initial_balance: number;
  aliases: string;
  sort_order: number;
  total_spent: number;
  total_in: number;
  total_out: number;
  current_balance: number;
};

export type WalletTransfer = {
  id: number;
  date: string;
  wallet_id: number;
  wallet_name?: string;
  amount: number;
  transfer_group: string;
  note: string;
  ts: number;
};

export type ExpenseRow = {
  id: number;
  code: string;
  date: string;
  time: string;
  category: string;
  description: string;
  qty: number;
  unit: string;
  unit_price: number;
  amount: number;
  wallet_id: number;
  wallet_name?: string;
  merchant: string;
  receipt_code: string;
  source: string;
  file_id: number | null;
  note: string;
  ts: number;
};

/** Local YYYY-MM-DD and HH:mm for the user's configured timezone. */
export function localNowParts(c: Ctx, tsSec = now()): { date: string; time: string; month: string; hour: number } {
  const d = new Date((tsSec + tzOffset(c) * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const y = d.getUTCFullYear();
  const m = p(d.getUTCMonth() + 1);
  const day = p(d.getUTCDate());
  const hour = d.getUTCHours();
  const min = p(d.getUTCMinutes());
  return { date: `${y}-${m}-${day}`, time: `${p(hour)}:${min}`, month: `${y}-${m}`, hour };
}

/** Previous month string "YYYY-MM" for a given "YYYY-MM". */
export function prevMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  const ny = m === 1 ? y - 1 : y;
  const nm = m === 1 ? 12 : m - 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

/** Format VND integer as "45.000đ" (negative: "-45.000đ"). */
export function fmtVnd(n: number): string {
  const r = Math.round(n);
  const sign = r < 0 ? "-" : "";
  const s = String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${s}đ`;
}

/** Parse Vietnamese money shorthand ("45k", "1tr2", "1.5tr", "2 củ", "150.000đ") into integer VND, or null. */
export function parseVnd(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const mSplit = s.match(/^(\d+)\s*(?:tr|triệu|trieu|củ|cu)\s*(\d{1,3})$/);
  if (mSplit) {
    const whole = Number(mSplit[1]);
    const frac = Number(mSplit[2].padEnd(3, "0")) * 1000;
    return whole * 1_000_000 + frac;
  }
  const mMil = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:tr|triệu|trieu|củ|cu)$/);
  if (mMil) return Math.round(Number(mMil[1].replace(",", ".")) * 1_000_000);
  const mK = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:k|nghìn|nghin|ngàn|ngan|cành|canh)(?:\s*vnd)?$/);
  if (mK) return Math.round(Number(mK[1].replace(",", ".")) * 1_000);
  const mPlain = s.match(/^(\d{1,3}(?:[.,]\d{3})+|\d+)\s*(?:đ|d|vnd)?$/);
  if (mPlain) return Number(mPlain[1].replace(/[.,]/g, ""));
  return null;
}

function foldCat(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const CATEGORY_ALIASES: Record<string, ExpenseCategory> = {
  "an uong": "Ăn uống",
  "do an": "Ăn uống",
  "do uong": "Ăn uống",
  "nuoc uong": "Ăn uống",
  "di cho": "Đi chợ",
  "di chuyen": "Di chuyển",
  "nha o": "Nhà ở",
  "hoa don": "Hóa đơn",
  "mua sam": "Mua sắm",
  "suc khoe": "Sức khỏe",
  "giai tri": "Giải trí",
  "hoc tap": "Học tập",
  "cong viec": "Công việc",
  "gia dinh": "Gia đình & Quà",
  "gia dinh & qua": "Gia đình & Quà",
  "tra no": "Trả nợ",
  khac: "Khác",
};

/**
 * Map to a preset category when it matches.
 * Otherwise keep a short new name so the ledger can grow categories on its own.
 */
export function normalizeCategory(cat?: string): string {
  if (!cat?.trim()) return "Khác";
  const folded = foldCat(cat);
  const found = EXPENSE_CATEGORIES.find((x) => foldCat(x) === folded);
  if (found) return found;
  if (CATEGORY_ALIASES[folded]) return CATEGORY_ALIASES[folded];
  const cleaned = cat
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}\s&/-]/gu, "")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 40) return "Khác";
  if (!/\p{L}/u.test(cleaned)) return "Khác";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** Generate next sequential code like CT-261124-01 or HD-261124-01. */
export async function nextCode(c: Ctx, col: "code" | "receipt_code", prefix: "CT" | "HD", date: string): Promise<string> {
  const yymmdd = date.replace(/-/g, "").slice(2, 8);
  const like = `${prefix}-${yymmdd}-%`;
  const row = await c.env.DB.prepare(`SELECT MAX(${col}) AS m FROM expenses WHERE ${col} LIKE ?`).bind(like).first<{ m: string | null }>();
  const last = row?.m ? Number(row.m.split("-").pop() ?? 0) : 0;
  return `${prefix}-${yymmdd}-${String(last + 1).padStart(2, "0")}`;
}
