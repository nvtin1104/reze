// From a message to actions: rules first, the model when they find nothing. Nothing is written here.

import { Ctx, getS, tzOffset } from "../config";
import { countAmounts, EXPENSE_CATEGORIES, findAmount, normalizeCategory, parseVnd } from "../life/types";
import { listWalletBalances } from "../life/wallets";
import { fmtLocalFull, parseWhen } from "../timeutil";
import { now } from "../utils";
import { BotAction } from "./actionTypes";
import { aiJson } from "./json";
import { modelFor } from "./models";
import {
  hasSpendVerb, isAccented, isFromSomeone, isIncome, isLoan, isMoneyQuestion, isTalk, splitItems, takeDate,
  takeWallet,
} from "./money";
import { foldVn, normalizeManageText } from "./typo";

/** Heuristic: does this message look like a manage/mutate request (or confirm/cancel)? */
export function looksLikeManage(text: string): boolean {
  const t = normalizeManageText(text);
  if (!t || t.length > 2000) return false;
  if (CONFIRM_RE.test(t) || CANCEL_RE.test(t)) return true;
  if (MANAGE_RE.test(t)) return true;
  // Any figure with a money unit: the parser or the model decides whether something was paid.
  if (countAmounts(t) > 0) return true;
  if (findAmount(t, { bareMeansK: SPEND_VERB_RE.test(t) }) && /(ví|tiền|mặt|momo|chi|tiêu|mua|hết|tốn|ăn|uống|cafe|cà\s*phê|nước|phở|cơm|nạp|thêm|rút|chuyển|ngân\s*hàng|bank)/i.test(t)) return true;
  return false;
}

export const CONFIRM_RE = /^(?:có|ok|oke|okay|ừ|ừm|đúng|xác\s*nhận|confirm|yes|y|được|làm\s*đi|ok\s*em)[\s!.]*$/i;
export const CANCEL_RE = /^(?:không|hủy|huỷ|thôi|cancel|no|n|đừng)[\s!.]*$/i;
const MANAGE_RE =
  /(?:thêm\s+\d|nạp\s+|cộng\s+\d|rút\s+\d|chi\s+\d|tiêu\s+\d|mua\s+\d|chuyển\s+\d|trả\s*nợ|đối\s*soát|ngân\s*sách|số\s*dư|xem\s*ví|tạo\s+ví|thêm\s+ví|ghi\s*chú|tìm\s*ghi\s*chú|note\b|nhắc\s+|todo\b|danh\s*sách\s*việc|nhớ\s*[:：]|nhớ\s+rằng|quên\s*[:：]|clip\b|copy\s+|xóa\s+|xoá\s+|sửa\s+|cập\s*nhật|check\s*todo|check\s*note)/i;
/** Spend verbs: after these a bare "45" means 45k ("chi 45 ăn phở", "hết 20 gửi xe"). */
const SPEND_VERB_RE = /(?:^|\s)(?:chi|tiêu|mua|hết|tốn|mất)\s/i;

function extractAmount(raw: string, bareMeansK = false): number | null {
  return findAmount(raw, { bareMeansK })?.value ?? null;
}

function parseAmountField(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.round(v);
  if (typeof v === "string") return parseVnd(v.trim()) ?? (Number(v.replace(/[.,\s]/g, "")) || null);
  return null;
}

export function amountToken(rest: string, bareMeansK = false): string | null {
  return findAmount(rest, { bareMeansK })?.token ?? null;
}

export function cleanWalletName(raw: string): string {
  return raw
    .replace(/\s+giúp.*$/i, "")
    .replace(/^(?:ví\s+)/i, "")
    .replace(/\s*\d+(?:[.,]\d+)?\s*(?:k|tr|đ|nghìn|ngàn)?$/i, "")
    .trim();
}

const NOT_A_CATEGORY = /(?<!\p{L})(?:đi|về|với|ở|tại|tụi|bọn|hôm|nay|qua|sáng|trưa|chiều|tối|khuya|đêm)(?!\p{L})/iu;

function deriveCategoryName(desc: string): string | null {
  const cleaned = desc
    .replace(/(?<!\p{L})(?:mua|chi|tiêu|tiền|cho|vừa|mới|hết|rồi|anh|em|cái|món|giúp|với|nhé|nha|ạ|của|một|ly|chai|gói|hộp)(?!\p{L})/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
  // A long phrase describes one purchase, it is not a category.
  if (cleaned.length < 2 || cleaned.length > 28 || cleaned.split(" ").length > 3) return null;
  // When, where to or with whom is not what the money went on ("đi với tụi nhỏ").
  if (NOT_A_CATEGORY.test(cleaned)) return null;
  if (!/\p{L}/u.test(cleaned)) return null;
  return normalizeCategory(cleaned);
}

/** Preset category when the words make it obvious. */
function presetCategory(desc: string): string | null {
  // Words that only look like a keyword once the accents are gone ("sạch" / "sách", "bé" / "be").
  const d = foldVn(desc.normalize("NFC").replace(/(?<!\p{L})(?:sạch|sạc|bé|bè|bẻ|phố|phó|thuộc|ấn|ảo|bụn|hộc|xé)(?!\p{L})/giu, " "));
  if (/\bbua\s*(?:sang|trua|chieu|toi|khuya|an|phu|xe)\b|\b(?:lau|nuong|nhau|buffet|tra\s*da|an\s*vat)\b/.test(d)) return "Ăn uống";
  if (/^(?:sang|trua|toi|khuya)$/.test(d)) return "Ăn uống";
  if (/tien\s*dien|tien\s*nuoc(?!\s*(?:uong|ngot|suoi|khoang|ep))|hoa\s*don|\bbill\b|cuoc|wifi|internet|dien\s*luc|\bevn\b/.test(d)) return "Hóa đơn";
  if (/nuoc\s*(?:uong|ngot|suoi|khoang|ep|cam|dua|tang\s*luc)|tra\s*sua|cafe|ca\s*phe|sting|pepsi|coca|7\s*up|(?:^|\s)(?:mua\s+)?nuoc(?:\s|$)/.test(d)) return "Ăn uống";
  if (/\bpho\b|\bcom\b|\bbun\b|\ban\b|an\s*sang|lunch|dinner|do\s*an|\bbanh\b|mua\s*sua|sua\s*(?:tuoi|dac|chua|bot)/.test(d)) return "Ăn uống";
  if (/grab|\bxe\b|xang|taxi|bus|ship|grabbike|\bbe\b|gojek/.test(d)) return "Di chuyển";
  if (/thuoc|kham|benh|suc\s*khoe/.test(d)) return "Sức khỏe";
  if (/game|phim|netflix|spotify|giai\s*tri/.test(d)) return "Giải trí";
  if (/\bhoc\b|sach|khoa\s*hoc|course/.test(d)) return "Học tập";
  if (/\bdi\s*cho\b|sieu\s*thi|vinmart|coop/.test(d)) return "Đi chợ";
  if (/\bmua\b|shopee|lazada|tiki|\bao\b|\bgiay\b|tui\s*xach/.test(d)) return "Mua sắm";
  return null;
}

/** Preset match when obvious; otherwise a new short category name (not forced to Khác). */
export function guessCategory(desc: string): string {
  const preset = presetCategory(desc);
  if (preset) return preset;
  const derived = deriveCategoryName(desc);
  if (derived && derived !== "Khác") return derived;
  return "Khác";
}

function spendDescription(t: string, bareMeansK = SPEND_VERB_RE.test(` ${t} `)): string {
  const token = amountToken(t, bareMeansK);
  let desc = (token ? t.replace(token, " ") : t).replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    const next = desc
      .replace(/^(?:vừa|mới|hết|anh|em|ơi|ghi|giúp(?:\s*em)?|cho(?=\s+(?:em|anh)\s))\s+/i, "")
      .replace(/^tiền\s+(?=mua\b|chi\b|tiêu\b|ăn\b|uống\b|nước\s*(?:uống|ngọt|suối|khoáng|ép))/i, "")
      .replace(/\s+(?:rồi|nha|nhé|ạ|giúp|với|nhé)$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (next === desc) break;
    desc = next;
  }
  return desc || "Chi tiêu";
}

/** One spend or income sentence ("chi 45k ăn phở", "cafe 35k momo", "hôm qua hết 20k gửi xe", "nhận lương 15tr"). */
function moneySentence(full: string, accented: boolean): BotAction | null {
  if (full.length > 120 || isMoneyQuestion(full)) return null;
  if (/^(?:thêm|xem|số\s*dư|ví|nhớ|quên|nhắc|todo|note|ghi\s*chú|copy|clip|xóa|xoá|hủy|huỷ|bỏ|sửa|sua|đổi|cập\s*nhật)(?!\p{L})/iu.test(full)) return null;
  const { text: undated, date } = takeDate(full);
  const { text: t, wallet } = takeWallet(undated);

  if (isIncome(undated, accented)) {
    const amount = extractAmount(t);
    return amount && (isFromSomeone(undated, accented) || !isTalk(t, accented))
      ? { type: "wallet.topup", amount, wallet, date, note: spendDescription(t) }
      : null;
  }
  if (/(?<!\p{L})(?:nạp|cộng|rút|chuyển|trả\s*nợ|đối\s*soát|ngân\s*sách)(?!\p{L})/iu.test(t)) return null;

  const command = /^(?:chi|tiêu|mua)\s/i.test(t);
  if (!command && (isTalk(t, accented) || isLoan(t, accented))) return null;
  const amount = extractAmount(t, command || SPEND_VERB_RE.test(` ${t} `));
  if (!amount || amount <= 0) return null;
  const description = command ? spendDescription(t.replace(/^(?:chi|tiêu|mua)\s+/i, ""), true) : spendDescription(t);
  if (!command) {
    if (!/\p{L}{2,}/u.test(description)) return null;
    if (/^(?:tiền|ví|mặt|ok|oke|ừ|uh|à|ạ|hả|vậy|thế|rồi|đi|em|anh|chi tiêu)$/i.test(description)) return null;
    // A long sentence with no sign of paying is left to the model instead of being booked.
    if (description.split(" ").length > 4 && !hasSpendVerb(t, accented) && !presetCategory(description)) return null;
  }
  return { type: "expense.create", amount, description, wallet, date, category: guessCategory(/^mua\s/i.test(t) ? `mua ${description}` : description) };
}

/** "cafe 35k, phở 50k và 20k gửi xe" → one action each, or [] when any part is unclear (never a partial booking). */
function severalItems(t: string, accented: boolean): BotAction[] {
  const parts = splitItems(t, (s) => countAmounts(s) > 0);
  if (parts.some((p) => countAmounts(p) > 1)) return [];
  const got = parts.map((p) => moneySentence(p, accented));
  if (!got.length || got.some((a) => !a)) return [];
  const items = got as Extract<BotAction, { type: "expense.create" | "wallet.topup" }>[];
  // A day said once, or "bằng momo" at the end, covers the whole list.
  const day = items[0].date ?? items[items.length - 1].date;
  const last = takeWallet(parts[parts.length - 1]);
  const shared = last.paidWith && items.slice(0, -1).every((a) => !a.wallet) ? last.wallet : undefined;
  return items.map((a) => ({ ...a, date: a.date ?? day, wallet: a.wallet ?? shared }));
}

/** "xóa khoản cafe 35k", "sửa khoản phở thành 60k". */
function editExpense(t: string): BotAction | null {
  const about = (raw: string) => {
    const code = raw.match(/CT-\d{6}-\d+/i)?.[0].toUpperCase();
    const was = findAmount(raw);
    const query = takeDate(was ? raw.replace(was.token, " ") : raw).text
      .replace(/\s+(?:đi|giúp|nha|nhé|với|ạ|em|anh)(?:\s+(?:em|anh|nha|nhé|với))*$/i, "").replace(/\s+/g, " ").trim();
    return code ? { code } : { query: query || undefined, was: was?.value };
  };
  if (/^\S+\s+(?:cái\s+|lại\s+)?(?:việc|todo|ghi\s*chú|note|ví|ngân\s*sách|trí\s*nhớ)(?!\p{L})/iu.test(t)) return null;

  const set = t.match(/^(?:sửa|sua|đổi|chỉnh)\s+(?:lại\s+)?(?:(?:khoản|khoan)\s+(?:chi\s+)?)?(.+?)\s+(?:thành|thanh|sang|còn|là|lên|xuống)\s+(\d.*)$/i);
  if (set) {
    const amount = findAmount(set[2], { bareMeansK: true });
    if (amount?.index === 0) return { type: "expense.update", ...about(set[1]), amount: amount.value };
  }
  const del = t.match(/^(?:xóa|xoá|hủy|huỷ|bỏ)\s+(?:giúp\s+(?:em\s+|anh\s+)?)?((?:khoản|khoan|giao\s+dịch)\s+(?:chi\s+)?)?(.+)$/i);
  if (del && (del[1] || findAmount(del[2]) || /CT-\d{6}/i.test(del[2]))) return { type: "expense.delete", ...about(del[2]) };
  return null;
}

/**
 * Commands that carry the owner's own words. Read from the original text, so the typo fixer
 * (meant for verbs and wallet names) never rewrites a note, a reminder or a memory.
 */
function contentAction(raw: string): BotAction | null {
  const grab = (re: RegExp) => raw.match(re)?.[1].trim() || null;

  const search = grab(/^(?:tìm\s*ghi\s*chú|tim\s*ghi\s*chu|checknote|search\s*note)\s*[:：]?\s*([\s\S]+)$/i);
  if (search) return { type: "note.search", query: search };
  const note = grab(/^(?:ghi\s*chú|ghi\s*chu|note)(?=[\s:：])\s*[:：]?\s*([\s\S]+)$/i);
  if (note) return { type: "note.create", text: note };
  const todo = grab(/^(?:[Nn]hắc|[Nn]hac|NHẮC|NHAC)(?:\s+(?:em|anh|mình)(?=\s+(?!\p{Lu})))?(?=[\s:：])\s*[:：]?\s*([\s\S]+)$/u);
  if (todo) return { type: "todo.create", title: todo.replace(/\s+/g, " "), when: null };
  // Colon / "rằng" / "giúp" required, so "nhớ em" stays chat.
  const mem = grab(/^(?:(?:nhớ|nho)\s*(?:rằng|giúp(?:\s*em)?\s*[:：]?|[:：])|remember\s*[:：]?)\s*([\s\S]+)$/i);
  if (mem) return { type: "memory.add", text: mem };
  const forget = grab(/^(?:quên|quen)\s*[:：]\s*([\s\S]+)$/i);
  if (forget) return { type: "memory.forget", query: forget };
  const clip = grab(/^(?:copy|clip|coppy)(?=[\s:：])\s*[:：]?\s*([\s\S]+)$/i);
  if (clip) return { type: "clip.add", text: clip };
  return null;
}

/** Fast path for common Vietnamese money / task phrases (no LLM). */
export function heuristicActions(text: string): BotAction[] {
  const raw = text.normalize("NFC").trim();
  const t = normalizeManageText(raw);
  const accented = isAccented(raw);
  if (CONFIRM_RE.test(t)) return [{ type: "confirm.execute" }];
  if (CANCEL_RE.test(t)) return [{ type: "confirm.cancel" }];

  const content = contentAction(raw) ?? contentAction(t);
  if (content) return [content];
  const edit = editExpense(t);
  if (edit) return [edit];
  if (isFromSomeone(t, accented) && countAmounts(t) === 1) {
    const got = moneySentence(t, accented);
    if (got) return [got];
  }
  if (countAmounts(t) > 1) return isMoneyQuestion(t) ? [] : severalItems(raw.split("\n").map(normalizeManageText).join("\n"), accented);

  // "hôm qua chuyển 100k từ tiền mặt sang momo": the same command, on that day.
  const cut = takeDate(t);
  if (cut.date && /^(?:anh\s+)?(?:nạp|thêm|cộng|rút|chuyển|trả)\s/i.test(cut.text)) {
    const moves = heuristicActions(cut.text);
    if (moves.length && moves.every((a) => a.type.startsWith("wallet.") || a.type === "expense.create")) {
      return moves.map((a) => ({ ...a, date: cut.date }) as BotAction);
    }
  }

  const newWallet = t.match(/^(?:tạo|thêm)\s+ví\s+(.+)$/i);
  if (newWallet) {
    const raw = newWallet[1].replace(/\s+giúp.*$/i, "").trim();
    const isDebt = /(?:^|\s)(?:nợ|trả\s*sau)(?:\s|$)/i.test(raw);
    const name = raw.replace(/^(?:nợ|trả\s*sau)\s+/i, "").trim() || raw;
    if (name) return [{ type: "wallet.create", name, is_debt: isDebt || undefined }];
  }

  // Topup: "thêm/nạp/cộng 500k vào tiền mặt" (not a transfer)
  const topup = t.match(
    /(?:thêm|nạp|cộng)\s+(.+?)\s+(?:vào|vô)\s+(?:ví\s+)?(.+?)(?:\s+giúp.*)?$/i,
  );
  if (topup && !/(chi|tiêu|mua|chuyển)\b/i.test(t)) {
    const amount = parseVnd(topup[1].trim()) ?? extractAmount(topup[1]);
    if (amount && amount > 0) {
      return [{ type: "wallet.topup", amount, wallet: topup[2].replace(/giúp.*$/i, "").trim() }];
    }
  }

  // Withdraw: "rút 200k từ momo"
  const withdraw = t.match(/rút\s+(.+?)\s+(?:từ|ở|từ\s+ví)\s+(.+)$/i);
  if (withdraw) {
    const amount = parseVnd(withdraw[1].trim()) ?? extractAmount(withdraw[1]);
    if (amount && amount > 0) {
      return [{ type: "wallet.withdraw", amount, wallet: withdraw[2].trim() }];
    }
  }

  // Transfer variants:
  // "chuyển 100k từ tiền mặt sang momo"
  // "chuyền 100k vào ngân hàng từ tiền mặt"
  // "chuyển 100k vào ngân hàng"
  const xferFromTo = t.match(/chuyển\s+(.+?)\s+từ\s+(.+?)\s+(?:sang|qua|đến|tới|vào|vô)\s+(.+)$/i);
  if (xferFromTo) {
    const amount = parseVnd(xferFromTo[1].trim()) ?? extractAmount(xferFromTo[1]);
    if (amount && amount > 0) {
      return [{
        type: "wallet.transfer",
        amount,
        from: cleanWalletName(xferFromTo[2]),
        to: cleanWalletName(xferFromTo[3]),
      }];
    }
  }
  const xferToFrom = t.match(/chuyển\s+(.+?)\s+(?:sang|qua|đến|tới|vào|vô)\s+(.+?)\s+từ\s+(.+)$/i);
  if (xferToFrom) {
    const amount = parseVnd(xferToFrom[1].trim()) ?? extractAmount(xferToFrom[1]);
    if (amount && amount > 0) {
      return [{
        type: "wallet.transfer",
        amount,
        to: cleanWalletName(xferToFrom[2]),
        from: cleanWalletName(xferToFrom[3]),
      }];
    }
  }
  const xferToOnly = t.match(/chuyển\s+(.+?)\s+(?:sang|qua|đến|tới|vào|vô)\s+(.+)$/i);
  if (xferToOnly && !/\btừ\b/i.test(t)) {
    const amount = parseVnd(xferToOnly[1].trim()) ?? extractAmount(xferToOnly[1]);
    if (amount && amount > 0) {
      return [{
        type: "wallet.transfer",
        amount,
        from: "tiền mặt",
        to: cleanWalletName(xferToOnly[2]),
      }];
    }
  }

  // Pay debt: "trả nợ vts 500k bằng tiền mặt", "trả 500k nợ vts từ tiền mặt"
  if (/trả\s*nợ|trả\s+.*\s+nợ|pay\s*debt/i.test(t)) {
    const amount = extractAmount(t);
    if (amount && amount > 0) {
      const from =
        t.match(/(?:bằng|từ|dùng)\s+(?:ví\s+)?([^,]+?)(?:\s+giúp.*)?$/i)?.[1]?.trim()
        || t.match(/từ\s+(.+?)\s+(?:trả|sang|vào)/i)?.[1]?.trim();
      let to =
        t.match(/trả\s*nợ\s+(?:ví\s+)?(.+?)(?:\s+\d|\s+(?:bằng|từ|dùng)|$)/i)?.[1]?.trim()
        || t.match(/nợ\s+(?:ví\s+)?(.+?)(?:\s+\d|\s+(?:bằng|từ|dùng)|$)/i)?.[1]?.trim()
        || t.match(/(?:vts(?:\s*momo)?|ví\s*trả\s*sau|trả\s*sau)/i)?.[0]?.trim();
      // Strip trailing amount crumbs from wallet names
      if (to) to = to.replace(/\s*\d+(?:[.,]\d+)?\s*(?:k|tr|đ|nghìn|ngàn)?$/i, "").trim();
      if (from) {
        const f = from.replace(/\s*\d+(?:[.,]\d+)?\s*(?:k|tr|đ|nghìn|ngàn)?$/i, "").trim();
        return [{ type: "wallet.pay_debt", amount, from: f || "tiền mặt", to: to || "vts" }];
      }
      return [{ type: "wallet.pay_debt", amount, from: "tiền mặt", to: to || "vts" }];
    }
  }

  // Budget
  const budget = t.match(/(?:đặt|set|đổi)?\s*ngân\s*sách(?:\s*tháng)?\s+(.+)$/i);
  if (budget) {
    const amount = parseVnd(budget[1].trim()) ?? extractAmount(budget[1]);
    if (amount != null && amount >= 0) return [{ type: "budget.set", amount }];
  }

  // Balance / summary
  if (/^(?:số\s*dư|ví|xem\s*ví|tổng\s*chi|chi\s*tháng|thống\s*kê)(?:\s|$)/i.test(t) || /số\s*dư|ví\s+nào|còn\s+bao\s*nhiêu\s*tiền/i.test(t)) {
    return [{ type: "life.summary" }];
  }

  // Todo list
  if (/^(?:việc|todo|danh\s*sách\s*việc|checktodo)(?:\s|$)/i.test(t)) {
    return [{ type: "todo.list", filter: /xong|done/i.test(t) ? "done" : /hôm\s*nay|today/i.test(t) ? "today" : "open" }];
  }

  // Forget
  const forget = t.match(/^(?:quên\s*(?:đi)?\s*[:：]?|forget\s*[:：]?)\s*(.+)$/i);
  if (forget && !/^(?:đi|em|anh|mất|rồi)/i.test(forget[1].trim())) {
    return [{ type: "memory.forget", query: forget[1].trim() }];
  }

  const todo = t.match(/^(?:việc|todo)\s*[:：]\s*(.+)$/i);
  if (todo) return [{ type: "todo.create", title: todo[1].trim(), when: null }];

  const narrative = moneySentence(t, accented);
  if (narrative) return [narrative];

  return [];
}

/** Ask parse model for structured actions when heuristics miss. */
export async function parseActionsAi(c: Ctx, text: string): Promise<BotAction[]> {
  if (getS(c, "ai_enabled") !== "1") return [];
  const off = tzOffset(c);
  const wallets = await listWalletBalances(c).catch(() => []);
  const walletNames = wallets.map((w) => w.name).join(", ") || "Tiền mặt";
  const cats = EXPENSE_CATEGORIES.join(", ");
  const sys =
    `Bây giờ là ${fmtLocalFull(now(), off)} (giờ địa phương).\n` +
    `Bạn trích xuất thao tác quản lý từ tin nhắn người dùng. Chỉ trả JSON: {"actions":[...]}.\n` +
    `Ví hiện có: ${walletNames}. Nếu anh nêu ví chưa có, vẫn ghi đúng tên — hệ thống tự tạo ví mới số dư 0đ. Không bịa tên ví khi anh không nói.\n` +
    `Danh mục có sẵn: ${cats}.\n` +
    `Nhiều khoản trong một tin → mỗi khoản một action. Tiền NHẬN được (lương, thưởng, được cho, được trả, bán đồ) → wallet.topup, không phải expense.create.\n` +
    `Giá cả, số dư đang có, mong muốn, dự định chưa trả tiền → {"actions":[]}.\n` +
    `date: "YYYY-MM-DD", chỉ ghi khi người dùng nói ngày khác hôm nay.\n` +
    `Bạn có toàn quyền phân tích và ghi. Tin tường thuật chi tiêu vẫn là thao tác, không cần chữ "ghi"/"chi": ` +
    `"10k tiền mua nước", "cafe 35k", "vừa mua nước 10 nghìn", "hết 20k gửi xe" → expense.create.\n` +
    `Chỉ trả {"actions":[]} khi là câu hỏi, chào hỏi, hoặc trò chuyện (có "?", "bao nhiêu", "còn không", "tại sao"). Không hỏi lại, không bảo người dùng tự kiểm tra sổ.\n` +
    `category: dùng danh mục có sẵn nếu khớp. Nếu không khớp, đặt tên mới ngắn (2–4 chữ tiếng Việt) — hệ thống tự tạo danh mục đó, đừng ép "Khác" khi nội dung cụ thể.\n` +
    `Các type hợp lệ:\n` +
    `- expense.create {amount, description?, category?, wallet?, date?, merchant?, note?}\n` +
    `- expense.delete {id?|code?|query?}\n` +
    `- expense.update {id?|code?|query?, amount?, description?, category?, wallet?, note?}\n` +
    `- wallet.topup {amount, wallet?, note?, date?}  // nạp/thêm tiền vào ví\n` +
    `- wallet.withdraw {amount, wallet?, note?, date?}\n` +
    `- wallet.transfer {amount, from?, to?, note?, date?}\n` +
    `- wallet.pay_debt {amount, from?, to?, note?, date?}  // trả nợ VTS/ví trả sau bằng tiền mặt; from=ví thường, to=ví nợ (vd to:"vts")\n` +
    `- wallet.reconcile {amount, wallet?}  // đối soát số dư thực tế\n` +
    `- wallet.create {name, is_debt?}  // tạo ví mới; is_debt true nếu là ví nợ/trả sau\n` +
    `- wallet.delete {wallet?}\n` +
    `- budget.set {amount}\n` +
    `- life.summary {}\n` +
    `- todo.create {title, body?, when?: "YYYY-MM-DD HH:MM"|null, priority?}\n` +
    `- todo.done {id?|query?}\n` +
    `- todo.delete {id?|query?}\n` +
    `- todo.list {filter?: open|done|today|all}\n` +
    `- note.create {text}\n` +
    `- note.update {id?|query?, text?, title?}\n` +
    `- note.delete {id?|query?}\n` +
    `- note.search {query}\n` +
    `- memory.add {text}\n` +
    `- memory.forget {query?|id?}\n` +
    `- clip.add {text}\n` +
    `amount là số VND nguyên (10000) hoặc chuỗi "10k". Không giải thích.`;

  try {
    const out = await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: text.slice(0, 1500) },
      ],
      max_tokens: 280,
    } as any);
    const j = aiJson<{ actions?: unknown[] }>(out);
    if (!Array.isArray(j?.actions)) return [];
    return j.actions.map(normalizeAction).filter((a): a is BotAction => Boolean(a));
  } catch (e) {
    console.error("parseActionsAi", e);
    return [];
  }
}

function normalizeAction(raw: unknown): BotAction | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const type = String(o.type ?? "").trim();
  const amount = parseAmountField(o.amount);

  switch (type) {
    case "expense.create":
      if (!amount) return null;
      return {
        type,
        amount,
        description: str(o.description),
        category: str(o.category),
        wallet: str(o.wallet),
        date: str(o.date),
        merchant: str(o.merchant),
        note: str(o.note),
      };
    case "expense.delete":
      return { type, id: num(o.id), code: str(o.code), query: str(o.query) };
    case "expense.update":
      return {
        type,
        id: num(o.id),
        code: str(o.code),
        query: str(o.query),
        amount: amount ?? undefined,
        description: str(o.description),
        category: str(o.category),
        wallet: str(o.wallet),
        note: str(o.note),
      };
    case "wallet.topup":
    case "wallet.withdraw":
      if (!amount) return null;
      return { type, amount, wallet: str(o.wallet), note: str(o.note), date: str(o.date) };
    case "wallet.transfer":
    case "wallet.pay_debt":
      if (!amount) return null;
      return { type, amount, from: str(o.from), to: str(o.to), note: str(o.note), date: str(o.date) };
    case "wallet.reconcile":
      if (amount == null) return null;
      return { type, amount, wallet: str(o.wallet) };
    case "wallet.create": {
      const name = str(o.name) || str(o.wallet);
      if (!name) return null;
      return { type, name, is_debt: o.is_debt === true || o.is_debt === 1 || o.is_debt === "1" };
    }
    case "wallet.delete":
      return { type, wallet: str(o.wallet) };
    case "budget.set": {
      const a = parseAmountField(o.amount);
      if (a == null && Number(o.amount) !== 0) return null;
      return { type, amount: a ?? 0 };
    }
    case "life.summary":
      return { type };
    case "todo.create": {
      const title = str(o.title);
      if (!title) return null;
      return {
        type,
        title,
        body: str(o.body),
        when: o.when === null ? null : str(o.when),
        priority: num(o.priority),
      };
    }
    case "todo.done":
    case "todo.delete":
      return { type, id: num(o.id), query: str(o.query) };
    case "todo.list": {
      const f = String(o.filter ?? "open");
      const filter = f === "done" || f === "today" || f === "all" ? f : "open";
      return { type, filter };
    }
    case "note.create": {
      const text = str(o.text) || str(o.body);
      if (!text) return null;
      return { type, text };
    }
    case "note.update":
      return { type, id: num(o.id), query: str(o.query), text: str(o.text), title: str(o.title) };
    case "note.delete":
      return { type, id: num(o.id), query: str(o.query) };
    case "note.search": {
      const query = str(o.query);
      if (!query) return null;
      return { type, query };
    }
    case "memory.add":
    case "clip.add": {
      const text = str(o.text);
      if (!text) return null;
      return { type, text };
    }
    case "memory.forget":
      return { type, query: str(o.query), id: num(o.id) };
    case "confirm.execute":
    case "confirm.cancel":
      return { type };
    default:
      return null;
  }
}

function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t || undefined;
}
function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

export async function resolveActions(c: Ctx, text: string): Promise<BotAction[]> {
  const t = normalizeManageText(text);
  // Pending confirmation short-circuit
  if (CONFIRM_RE.test(t) || CANCEL_RE.test(t)) {
    return heuristicActions(t);
  }
  let actions = heuristicActions(text);
  // Resolve relative times for heuristic todo.create
  actions = actions.map((a) => {
    if (a.type === "todo.create" && !a.when) {
      const parsed = parseWhen(a.title, now(), tzOffset(c));
      return {
        type: "todo.create" as const,
        title: parsed.title || a.title,
        body: a.body,
        when: parsed.when ? fmtLocalFull(parsed.when, tzOffset(c)) : null,
        priority: a.priority,
      };
    }
    return a;
  });

  if (actions.length) return actions;
  return parseActionsAi(c, text.trim());
}
