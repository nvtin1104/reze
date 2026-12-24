// Reading a Vietnamese money message: is it spending, income or just talk, on which day, from which wallet?
// Pure text functions (no DB, no AI); actions.ts turns the result into actions.

import { foldVn } from "./typo";

/** Word-bounded matcher that knows Vietnamese letters (`\b` breaks inside "chiều", "nợ"…). */
const word = (alts: string) => new RegExp(`(?<![\\p{L}\\d])(?:${alts})(?![\\p{L}\\d])`, "iu");

/** Fold the letters of a pattern but keep its escapes (`\\p{L}`, `\\S`) as they are. */
const foldPattern = (alts: string) => alts.split(/(\\p\{\w+\}|\\.)/).map((x, i) => (i % 2 ? x : x && x.trim() ? foldVn(x) : x)).join("");

type Pattern = { accented: RegExp; folded: RegExp };
const pat = (alts: string): Pattern => ({ accented: word(alts), folded: word(foldPattern(alts)) });

/** Accents carry meaning ("bán" / "bạn"), so they are ignored only when the whole message has none. */
export const isAccented = (s: string) => foldVn(s) !== s.toLowerCase().replace(/\s+/g, " ").trim();
const has = (t: string, p: Pattern, accented: boolean) => (accented ? p.accented.test(t) : p.folded.test(foldVn(t)));

// ---------- spending / income / talk ----------

const PEOPLE = "mẹ|má|bố|ba|bà|ông|bạn|chị|cô|dì|cậu|bác|sếp|vợ|công\\s+ty|khách|người\\s+yêu";
const ME = "(?:anh|mình|tôi|tui)(?!\\s+(?:trai|rể|họ))";

const FROM_SOMEONE = pat(
  `trả\\s+(?:lại\\s+|nợ\\s+)?(?:tiền\\s+)?(?:cho\\s+)?${ME}`
    + `|(?:${PEOPLE})(?:\\s+\\p{L}+)?\\s+(?:cho|gửi|chuyển|biếu|tặng|trả|lì\\s+xì)\\s+(?:lại\\s+)?(?:(?:cho\\s+)?${ME}\\s+)?(?:thêm\\s+|tiền\\s+)?\\d[\\p{L}\\d.,]*`
    + "|được\\s+(?:cho|tặng|biếu|lì\\s+xì|thưởng|trả|hoàn)",
);
const EARNED = pat("(?:nhận|lãnh|lĩnh)(?!\\s+(?:hàng|đơn|ship|phòng))|lương|thưởng|hoàn\\s+tiền|bán\\s.+");
const PAYS_OUT = pat("trả\\s+lương|phát\\s+lương|thưởng\\s+cho|mua|chi|tiêu|hết|tốn|mất|đóng|nộp");

/** Someone else gives or returns money to the owner ("mẹ cho 1tr", "bạn trả anh 200k"). */
export const isFromSomeone = (t: string, accented: boolean) =>
  !/^(?:trả|tra|cho|gửi|gui|anh|mình|minh|tôi)\s/i.test(t) && has(t, FROM_SOMEONE, accented) && !has(t, PAYS_OUT, accented);

export const isIncome = (t: string, accented: boolean) =>
  isFromSomeone(t, accented) || (!/^(?:cho|trả|tra|gửi|gui)\s/i.test(t) && has(t, EARNED, accented) && !has(t, PAYS_OUT, accented));

const SPENT = pat("chi|tiêu|mua|hết|tốn|mất|trả|đóng|nộp|ăn|uống|đổ|gửi|đặt|thuê|cho|biếu|tặng");
export const hasSpendVerb = (t: string, accented: boolean) => has(t, SPENT, accented);

const TALK = pat(
  "đang\\s+có|(?:anh|mình)\\s+có|còn|giá|trị\\s+giá|thích|muốn|định|tính\\s+mua|ước|sẽ|nếu|cần|dự\\s+tính|nợ|thiếu|vay|mượn"
    + "|ngày\\s+mai|(?:sáng|trưa|chiều|tối)\\s+mai|tuần\\s+sau|tháng\\s+sau",
);
const DONE = pat("vừa|mới|đã|hết|tốn|mất");
const LOAN = pat("vay|mượn");
/** Lending and borrowing move money but are neither spending nor income: left to the model. */
export const isLoan = (t: string, accented: boolean) => has(t, LOAN, accented);
const COMMAND = pat("ghi|chi|thêm|nạp|rút|chuyển|xóa|xoá|sửa|trả\\s+nợ|đặt|ngân\\s+sách|đối\\s+soát");

/** The amount is a price, a balance, a wish or a plan; nothing was paid. */
export const isTalk = (t: string, accented: boolean) =>
  (has(t, TALK, accented) || /^mai\s/i.test(t)) && !has(t, DONE, accented) && !isLoan(t, accented);

export const isMoneyQuestion = (t: string) =>
  /\?/.test(t)
  || /(?:bao nhiêu|tại sao|sao lại|là gì|kiểm tra|xem lại|đã (?:ghi|cập nhật)|có trong sổ|cái nào|được không|có nên|hay là)/i.test(t)
  || /\s(?:không|nhỉ|hả|chưa)(?:\s+(?:em|anh|ta|vậy))?[\s.!]*$/i.test(t)
  || /^(?:còn|hỏi|cho\s+hỏi)\s/i.test(t);

/**
 * Plain conversation that happens to mention money: must not even reach the action model.
 * Without accents the wording is too ambiguous to decide here, so the model still gets a look.
 */
export const isMoneyChat = (t: string) =>
  isAccented(t) && (isTalk(t, true) || isMoneyQuestion(t)) && !has(t, COMMAND, true);

// ---------- dates ----------

const DATE_RE: RegExp = word(
  "(?:(?:sáng|trưa|chiều|tối|đêm|sang|trua|chieu|toi|dem)\\s+)?(?:hôm|hom)\\s+(?:qua|kia|nay)"
    + "|(?:sáng|trưa|chiều|tối|đêm)\\s+(?:nay|qua(?=\\s*$|\\s+(?:anh|em|mình|đi|ăn|uống|mua|chi|tiêu|hết|đổ|\\d)))"
    + "|\\d{1,2}\\s+(?:ngày|ngay)\\s+(?:trước|truoc)"
    + "|(?:ngày|ngay|hôm|hom)\\s+\\d{1,2}/\\d{1,2}(?:/\\d{4})?",
);

/** Cut a day phrase out of the message: "hôm qua ăn phở" → { text: "ăn phở", date: "hôm qua" }. */
export function takeDate(t: string): { text: string; date?: string } {
  const m = t.match(DATE_RE);
  if (!m) return { text: t };
  return { text: t.replace(m[0], " ").replace(/\s+/g, " ").trim(), date: m[0] };
}

const iso = (y: number, m: number, d: number): string | undefined => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : undefined;
};

/** "hôm qua", "3 ngày trước", "ngày 12/12" or ISO → YYYY-MM-DD; undefined when it is not a real date. */
export function resolveDate(raw: string | undefined, today: string): string | undefined {
  const f = foldVn(raw ?? "");
  const [y, m, d] = today.split("-").map(Number);
  let x = f.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[ t])/);
  if (x) return iso(+x[1], +x[2], +x[3]);
  x = f.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  if (x) {
    const got = iso(x[3] ? +x[3] : y, +x[2], +x[1]);
    // A day without a year is the latest one that already happened.
    return got && !x[3] && got > today ? iso(y - 1, +x[2], +x[1]) : got;
  }
  x = f.match(/(\d{1,2}) ngay truoc/);
  const back = x ? +x[1] : /(?:^|\s)kia$/.test(f) ? 2 : /(?:^|\s)qua$/.test(f) ? 1 : /(?:^|\s)nay$/.test(f) ? 0 : null;
  return back === null ? undefined : new Date(Date.UTC(y, m - 1, d - back)).toISOString().slice(0, 10);
}

// ---------- wallet ----------

const WALLETS = "vts(?:\\s+momo)?|ví\\s+trả\\s+sau|trả\\s+sau|ví\\s+điện\\s+tử|momo|zalopay|tiền\\s+mặt|tm|chuyển\\s+khoản|ck|ngân\\s+hàng|banking|bank"
  + "|vcb|vietcombank|tpbank|techcombank|mbbank|acb|bidv|vietinbank|agribank|sacombank|vpbank|cash";
/** With "bằng / qua / từ" in front, short words are wallets too ("bằng thẻ", but not "mua thẻ điện thoại"). */
const PAID_WITH = word(`(?:trả\\s+)?(?:bằng|qua|từ|vào|vô)\\s+(?:ví\\s+)?(${WALLETS}|thẻ|card)|(?:quẹt|cà)\\s+(thẻ)`);
const NAMED = word(`(?:ví\\s+)?(${WALLETS})`);

export function takeWallet(t: string): { text: string; wallet?: string; paidWith?: boolean } {
  const p = t.match(PAID_WITH);
  const m = p ?? t.match(NAMED);
  if (!m) return { text: t };
  return { text: t.replace(m[0], " ").replace(/\s+/g, " ").trim(), wallet: m[1] ?? m[2], paidWith: Boolean(p) };
}

// ---------- several items in one message ----------

/** "cafe 35k, phở 50k và 20k gửi xe" → one part per amount. A decimal comma ("1,5tr") is not a separator. */
export function splitItems(t: string, hasAmount: (s: string) => boolean): string[] {
  const out: string[] = [];
  let carry = "";
  for (const piece of t.split(/\s*(?:,(?!\d)|;|\n|\s\+\s)\s*|\s+(?:và|va)\s+/i)) {
    const part = `${carry} ${piece}`.trim();
    if (!part || /^(?:tổng|tong)(?:\s|$)/i.test(piece)) continue;
    if (hasAmount(part)) { out.push(part); carry = ""; } else carry = part;
  }
  if (carry && out.length) out[out.length - 1] += ` ${carry}`;
  return out;
}
