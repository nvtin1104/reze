// Vietnamese money text: "45k" ↔ 45000. Pure functions, shared by the Worker and the web page.

/** Format VND integer as "45.000đ" (negative: "-45.000đ"). */
export function fmtVnd(n: number): string {
  const r = Math.round(n);
  const sign = r < 0 ? "-" : "";
  const s = String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${s}đ`;
}

// Spoken money units. "củ" = triệu, "cành" = nghìn, "trăm" alone means trăm nghìn when spending.
const MIL = "(?:tr|triệu|trieu|củ|cu)";
const THOU = "(?:k|nghìn|nghin|ngàn|ngan|cành|canh)";
const HUND = "(?:trăm|tram)";
const HALF = "(?:rưỡi|ruoi)";
const CUR = "(?:đồng|dong|vnđ|vnd|đ|d)";

/**
 * Parse Vietnamese money shorthand into integer VND, or null:
 * "45k", "1.5k", "50 cành", "1tr5", "1 triệu 2", "1 triệu 2 trăm", "2 triệu rưỡi",
 * "5 trăm", "2 trăm rưỡi", "5 trăm nghìn", "2 củ", "150.000đ", "35 nghìn đồng".
 */
export function parseVnd(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ").replace(new RegExp(`\\s*${CUR}$`), "").trim();
  if (!s) return null;
  let m = s.match(new RegExp(`^(\\d+)\\s*${MIL}\\s*${HALF}$`));
  if (m) return Number(m[1]) * 1_000_000 + 500_000;
  // "1tr5" = 1.5tr, "1 triệu 2 trăm" = 1.2tr, "1tr200k" = 1.2tr
  m = s.match(new RegExp(`^(\\d+)\\s*${MIL}\\s*(\\d{1,3})\\s*(${HUND}|${THOU})?$`));
  if (m) {
    const frac = /^(?:trăm|tram)$/.test(m[3] ?? "") ? Number(m[2]) * 100_000 : Number(m[2].padEnd(3, "0")) * 1000;
    return Number(m[1]) * 1_000_000 + frac;
  }
  m = s.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*${MIL}$`));
  if (m) return Math.round(Number(m[1].replace(",", ".")) * 1_000_000);
  m = s.match(new RegExp(`^(\\d+)\\s*${HUND}(\\s*${HALF})?(?:\\s*${THOU})?$`));
  if (m) return Number(m[1]) * 100_000 + (m[2] ? 50_000 : 0);
  m = s.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*${THOU}(\\s*${HALF})?$`));
  // "1.500k" groups thousands; "1.5k" / "1,5k" is a decimal.
  if (m) {
    const n = /[.,]\d{3}$/.test(m[1]) ? m[1].replace(/[.,]/g, "") : m[1].replace(",", ".");
    return Math.round(Number(n) * 1_000) + (m[2] ? 500 : 0);
  }
  m = s.match(/^(\d{1,3}(?:[.,]\d{3})+|\d+)$/);
  if (m) return Number(m[1].replace(/[.,]/g, ""));
  return null;
}

/** Words after a bare number that make it a count, time or size, never money. */
const NOT_MONEY_AFTER = /^\s*(?:giờ|gio|h\b|g\b|phút|phut|giây|cái|cai|ly|chai|lon|hộp|hop|gói|goi|người|nguoi|ngày|ngay|tháng|thang|năm|nam|tuần|tuan|lần|lan|tuổi|tuoi|lít|lit|kg|km|m\b|cm|%|\/|:|tầng|phòng|bát|tô|suất|phần|cốc|quả|trái|con|chiếc|đôi|bộ)/i;

const AMOUNT_TOKEN = new RegExp(
  "(?<![\\p{L}\\d.,#/:-])(?:"
    + `\\d+\\s*${MIL}\\s*${HALF}`
    + `|\\d+\\s*${MIL}\\s*\\d{1,3}(?:\\s*(?:${HUND}|${THOU}))?`
    + `|\\d+(?:[.,]\\d+)?\\s*${MIL}`
    + `|\\d+\\s*${HUND}(?:\\s*${HALF})?(?:\\s*${THOU})?`
    + `|\\d+(?:[.,]\\d+)?\\s*${THOU}(?:\\s*${HALF})?`
    + `|\\d{1,3}(?:[.,]\\d{3})+(?:\\s*${CUR})?`
    + `|\\d+\\s*${CUR}`
    + "|(\\d+)"
    + ")(?![\\p{L}\\d])",
  "giu",
);

export type FoundAmount = { value: number; token: string; index: number; bare: boolean };

/**
 * First money amount in free text. A figure with a unit ("35k", "1tr5", "50.000đ") wins over a bare number.
 * With `bareMeansK` (spend context like "chi 45 ăn phở") a bare number under 1000 is read as thousands;
 * bare numbers followed by a count/time word ("2 giờ", "3 ly") are never money.
 */
export function findAmount(text: string, opts?: { bareMeansK?: boolean }): FoundAmount | null {
  let bare: FoundAmount | null = null;
  for (const m of text.matchAll(AMOUNT_TOKEN)) {
    const token = m[0];
    const index = m.index ?? 0;
    if (m[1] === undefined) {
      const value = parseVnd(token);
      if (value && value > 0 && value < 1e12) return { value, token, index, bare: false };
      continue;
    }
    if (bare || !opts?.bareMeansK) continue;
    if (NOT_MONEY_AFTER.test(text.slice(index + token.length))) continue;
    const n = Number(m[1]);
    if (!n || n >= 1e12) continue;
    bare = { value: n < 1000 ? n * 1000 : n, token, index, bare: true };
  }
  return bare;
}

/** How many figures with a money unit the text holds ("cafe 35k, phở 50k" → 2). */
export function countAmounts(text: string): number {
  return [...text.matchAll(AMOUNT_TOKEN)].filter((m) => m[1] === undefined).length;
}
