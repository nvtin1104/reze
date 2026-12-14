import { addClip } from "../clips";
import { Ctx, delS, getS, setS, takeS, tzOffset } from "../config";
import { createExpenses, deleteExpense, getExpense, listExpenses, updateExpense } from "../life/expenses";
import { getLifeSummary } from "../life/stats";
import { EXPENSE_CATEGORIES, findAmount, fmtVnd, localNowParts, normalizeCategory, parseVnd } from "../life/types";
import {
  calcNetBalance,
  deleteWallet,
  formatWalletLine,
  listWalletBalances,
  matchWallet,
  payDebt,
  createWallet,
  reconcileWallet,
  recordTransfer,
  resolveWallet,
  tidyWalletName,
} from "../life/wallets";
import { createNote, deleteNote, getNote, listNotes, noteTitle, updateNote } from "../notes";
import { editCard } from "../telegram";
import { sayResult } from "./chat";
import { fmtLocal, fmtLocalFull, parseLocalFull, parseWhen } from "../timeutil";
import { createTodo, deleteTodo, listTodos, updateTodo } from "../todos";
import { now } from "../utils";
import { addMemories, deleteMemory, listMemories } from "./memory";
import { modelFor } from "./models";
import { aiParseNote } from "./parse";
import { searchNotes } from "./rag";
import { foldVn, normalizeManageText } from "./typo";

const PENDING_KEY = "pending_bot_action";
const PENDING_TTL_SEC = 180;

export type BotAction =
  | {
      type: "expense.create";
      amount: number;
      description?: string;
      category?: string;
      wallet?: string;
      date?: string;
      merchant?: string;
      note?: string;
    }
  | { type: "expense.delete"; id?: number; code?: string; query?: string; confirmed?: boolean }
  | {
      type: "expense.update";
      id?: number;
      code?: string;
      amount?: number;
      description?: string;
      category?: string;
      wallet?: string;
      note?: string;
    }
  | { type: "wallet.topup"; amount: number; wallet?: string; note?: string; date?: string }
  | { type: "wallet.withdraw"; amount: number; wallet?: string; note?: string; date?: string }
  | { type: "wallet.transfer"; amount: number; from?: string; to?: string; note?: string; date?: string }
  | { type: "wallet.pay_debt"; amount: number; from?: string; to?: string; note?: string; date?: string }
  | { type: "wallet.reconcile"; amount: number; wallet?: string }
  | { type: "wallet.create"; name: string; is_debt?: boolean }
  | { type: "wallet.delete"; wallet?: string; confirmed?: boolean }
  | { type: "budget.set"; amount: number }
  | { type: "life.summary" }
  | {
      type: "todo.create";
      title: string;
      body?: string;
      when?: string | null;
      priority?: number;
    }
  | { type: "todo.done"; id?: number; query?: string }
  | { type: "todo.delete"; id?: number; query?: string }
  | { type: "todo.list"; filter?: "open" | "done" | "today" | "all" }
  | { type: "note.create"; text: string }
  | { type: "note.update"; id?: number; query?: string; text?: string; title?: string }
  | { type: "note.delete"; id?: number; query?: string }
  | { type: "note.search"; query: string }
  | { type: "memory.add"; text: string }
  | { type: "memory.forget"; query?: string; id?: number }
  | { type: "clip.add"; text: string }
  | { type: "confirm.execute" }
  | { type: "confirm.cancel" };

export type ActionOutcome = {
  status: "ok" | "need_info" | "need_confirm" | "cancelled" | "error";
  fact: string;
};

export type ManageResult = {
  outcomes: ActionOutcome[];
  facts: string;
  /** Show Telegram inline Xác nhận / Hủy buttons. */
  needConfirm?: boolean;
  /** Set when a piece is missing: context for asking only that piece (`facts` is the plain question). */
  missing?: string;
  /** Only lookups ran (balance, lists, search): the facts are the answer and must be told in full. */
  readonly?: boolean;
};

type PendingPayload = { exp: number; actions: BotAction[]; summary: string };

const READONLY_TYPES = new Set<BotAction["type"]>([
  "life.summary",
  "todo.list",
  "note.search",
  "confirm.execute",
  "confirm.cancel",
]);

export function isMutatingAction(a: BotAction): boolean {
  return !READONLY_TYPES.has(a.type);
}

/** Human-readable preview before confirm. */
export function previewActions(actions: BotAction[]): string {
  const lines = actions.map((a) => {
    switch (a.type) {
      case "wallet.topup":
        return `Nạp ${fmtVnd(a.amount)} vào ${a.wallet || "ví mặc định"}`;
      case "wallet.withdraw":
        return `Rút ${fmtVnd(a.amount)} từ ${a.wallet || "ví mặc định"}`;
      case "wallet.transfer":
        return `Chuyển ${fmtVnd(a.amount)} từ ${a.from || "?"} sang ${a.to || "?"}`;
      case "wallet.pay_debt":
        return `Trả nợ ${fmtVnd(a.amount)} từ ${a.from || "tiền mặt"} vào ${a.to || "VTS"}`;
      case "wallet.reconcile":
        return `Đối soát ${a.wallet || "ví"} → ${fmtVnd(a.amount)}`;
      case "wallet.create":
        return `Tạo ví ${a.name}${a.is_debt ? " (ví nợ)" : ""}`;
      case "wallet.delete":
        return `Xóa ví ${a.wallet || "?"}`;
      case "expense.create":
        return `Ghi chi ${fmtVnd(a.amount)} — ${a.description || a.category || "chi tiêu"}`
          + (a.wallet ? ` (${a.wallet})` : "");
      case "expense.delete":
        return `Xóa khoản chi ${a.code || a.query || a.id || "?"}`;
      case "expense.update":
        return `Sửa khoản chi ${a.code || a.id || "?"}`;
      case "budget.set":
        return `Đặt ngân sách tháng ${fmtVnd(a.amount)}`;
      case "todo.create":
        return `Tạo việc: ${a.title}${a.when ? ` (${a.when})` : ""}`;
      case "todo.done":
        return `Đánh dấu xong: ${a.query || "#" + a.id}`;
      case "todo.delete":
        return `Xóa việc: ${a.query || "#" + a.id}`;
      case "note.create":
        return `Tạo ghi chú: ${a.text.slice(0, 80)}`;
      case "note.update":
        return `Sửa ghi chú ${a.query || "#" + a.id}`;
      case "note.delete":
        return `Xóa ghi chú ${a.query || "#" + a.id}`;
      case "memory.add":
        return `Nhớ: ${a.text.slice(0, 80)}`;
      case "memory.forget":
        return `Quên: ${a.query || "#" + a.id}`;
      case "clip.add":
        return `Lưu clipboard: ${a.text.slice(0, 60)}`;
      default:
        return a.type;
    }
  });
  return "Em hiểu anh muốn:\n" + lines.map((l) => `• ${l}`).join("\n")
    + "\nNhấn Xác nhận (hoặc trả lời có) để ghi — Hủy nếu sai.";
}

/** Heuristic: does this message look like a manage/mutate request (or confirm/cancel)? */
export function looksLikeManage(text: string): boolean {
  const t = normalizeManageText(text);
  if (!t || t.length > 2000) return false;
  if (CONFIRM_RE.test(t) || CANCEL_RE.test(t)) return true;
  if (MANAGE_RE.test(t)) return true;
  if (findAmount(t, { bareMeansK: SPEND_VERB_RE.test(t) }) && /(ví|tiền|mặt|momo|chi|tiêu|mua|hết|tốn|ăn|uống|cafe|cà\s*phê|nước|phở|cơm|nạp|thêm|rút|chuyển|ngân\s*hàng|bank)/i.test(t)) return true;
  return false;
}

const CONFIRM_RE = /^(?:có|ok|oke|okay|ừ|ừm|đúng|xác\s*nhận|confirm|yes|y|được|làm\s*đi|ok\s*em)[\s!.]*$/i;
const CANCEL_RE = /^(?:không|hủy|huỷ|thôi|cancel|no|n|đừng)[\s!.]*$/i;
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

async function loadPending(c: Ctx): Promise<PendingPayload | null> {
  const raw = (c.s[PENDING_KEY] ?? "").trim();
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingPayload & { action?: BotAction };
    // Migrate legacy single-action payload
    const actions = Array.isArray(p.actions) ? p.actions : p.action ? [p.action] : [];
    if (!actions.length || !p.exp) return null;
    if (p.exp < now()) {
      await delS(c, PENDING_KEY);
      return null;
    }
    return { exp: p.exp, actions, summary: p.summary || "" };
  } catch {
    return null;
  }
}

/** Claim the staged actions atomically, so a double tap / "ok ok" can't run them twice. */
async function takePending(c: Ctx): Promise<PendingPayload | null> {
  const raw = await takeS(c, PENDING_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingPayload & { action?: BotAction };
    const actions = Array.isArray(p.actions) ? p.actions : p.action ? [p.action] : [];
    if (!actions.length || !p.exp || p.exp < now()) return null;
    return { exp: p.exp, actions, summary: p.summary || "" };
  } catch {
    return null;
  }
}

/** When the staged manage action was created (seconds), or 0 when nothing is waiting. */
export async function pendingActionSince(c: Ctx): Promise<number> {
  const p = await loadPending(c);
  return p ? p.exp - PENDING_TTL_SEC : 0;
}

async function savePending(c: Ctx, actions: BotAction[], summary: string) {
  const payload: PendingPayload = { exp: now() + PENDING_TTL_SEC, actions, summary };
  await setS(c, PENDING_KEY, JSON.stringify(payload));
}

async function clearPending(c: Ctx) {
  await delS(c, PENDING_KEY);
}

function freshWallet(w: { created?: boolean; name: string }): string {
  return w.created ? ` Đã tạo ví mới "${w.name}" (0đ).` : "";
}

function markConfirmed(a: BotAction): BotAction {
  if (a.type === "expense.delete" || a.type === "wallet.delete") return { ...a, confirmed: true };
  return a;
}

function amountToken(rest: string, bareMeansK = false): string | null {
  return findAmount(rest, { bareMeansK })?.token ?? null;
}

function cleanWalletName(raw: string): string {
  return raw
    .replace(/\s+giúp.*$/i, "")
    .replace(/^(?:ví\s+)/i, "")
    .replace(/\s*\d+(?:[.,]\d+)?\s*(?:k|tr|đ|nghìn|ngàn)?$/i, "")
    .trim();
}

function deriveCategoryName(desc: string): string | null {
  const cleaned = desc
    .replace(/\b(?:mua|chi|tiêu|tiền|cho|vừa|mới|hết|rồi|anh|em|cái|món|giúp|với|nhé|nha|ạ|của|một|ly|chai|gói|hộp)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 28) return null;
  if (!/\p{L}/u.test(cleaned)) return null;
  return normalizeCategory(cleaned);
}

/** Preset match when obvious; otherwise a new short category name (not forced to Khác). */
function guessCategory(desc: string): string {
  const d = foldVn(desc);
  if (/tien\s*dien|tien\s*nuoc(?!\s*(?:uong|ngot|suoi|khoang|ep))|hoa\s*don|\bbill\b|cuoc|wifi|internet|dien\s*luc|\bevn\b/.test(d)) return "Hóa đơn";
  if (/nuoc\s*(?:uong|ngot|suoi|khoang|ep|cam|dua|tang\s*luc)|tra\s*sua|cafe|ca\s*phe|sting|pepsi|coca|7\s*up|(?:^|\s)(?:mua\s+)?nuoc(?:\s|$)/.test(d)) return "Ăn uống";
  if (/\bpho\b|\bcom\b|\bbun\b|\ban\b|an\s*sang|lunch|dinner|do\s*an|\bbanh\b|mua\s*sua|sua\s*(?:tuoi|dac|chua|bot)/.test(d)) return "Ăn uống";
  if (/grab|\bxe\b|xang|taxi|bus|ship|grabbike|\bbe\b|gojek/.test(d)) return "Di chuyển";
  if (/thuoc|kham|benh|suc\s*khoe/.test(d)) return "Sức khỏe";
  if (/game|phim|netflix|spotify|giai\s*tri/.test(d)) return "Giải trí";
  if (/\bhoc\b|sach|khoa\s*hoc|course/.test(d)) return "Học tập";
  if (/\bdi\s*cho\b|sieu\s*thi|vinmart|coop/.test(d)) return "Đi chợ";
  if (/\bmua\b|shopee|lazada|tiki/.test(d)) return "Mua sắm";
  const derived = deriveCategoryName(desc);
  if (derived && derived !== "Khác") return derived;
  return "Khác";
}

function isMoneyQuestion(t: string): boolean {
  if (/[?]/.test(t)) return true;
  return /(?:bao nhiêu|tại sao|sao lại|là gì|kiểm tra|xem lại|đã (?:ghi|cập nhật)|có trong sổ|đắt không|rẻ không)/i.test(t)
    || /^(?:còn|hỏi|cho\s+hỏi)\b/i.test(t);
}

function spendDescription(t: string): string {
  const token = amountToken(t, SPEND_VERB_RE.test(` ${t} `));
  let desc = (token ? t.replace(token, " ") : t).replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    const next = desc
      .replace(/^(?:vừa|mới|hết|anh|em|ơi|ghi|giúp(?:\s*em)?|cho)\s+/i, "")
      .replace(/^tiền\s+(?=mua\b|chi\b|tiêu\b|ăn\b|uống\b|nước\s*(?:uống|ngọt|suối|khoáng|ép))/i, "")
      .replace(/\s+(?:rồi|nha|nhé|ạ|giúp|với|nhé)$/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (next === desc) break;
    desc = next;
  }
  return desc || "Chi tiêu";
}

/**
 * Amount-first / narrative spends the verb-prefix rule misses:
 * "10k tiền mua nước", "cafe 35k", "hết 20k gửi xe".
 */
function looseSpendAction(t: string): BotAction | null {
  if (t.length > 120 || isMoneyQuestion(t)) return null;
  if (/(?:nạp|cộng|rút|chuyển|trả\s*nợ|đối\s*soát|ngân\s*sách)\b/i.test(t)) return null;
  if (/^(?:thêm|xem|số\s*dư|ví|nhớ|quên|nhắc|todo|note|ghi\s*chú|copy|clip)\b/i.test(t)) return null;
  const amount = extractAmount(t, SPEND_VERB_RE.test(` ${t} `));
  if (!amount || amount <= 0) return null;
  const description = spendDescription(t);
  if (!/\p{L}{2,}/u.test(description)) return null;
  if (/^(?:tiền|ví|mặt|ok|oke|ừ|uh|à|ạ|hả|vậy|thế|rồi|đi|em|anh)$/i.test(description)) return null;
  const walletHint = t.match(/\b(momo|zalopay|tiền\s*mặt|tm|banking|vcb|tpbank)\b/i)?.[1];
  return {
    type: "expense.create",
    amount,
    description,
    wallet: walletHint,
    category: guessCategory(description),
  };
}

/** Fast path for common Vietnamese money / task phrases (no LLM). */
export function heuristicActions(text: string): BotAction[] {
  const t = normalizeManageText(text);
  if (CONFIRM_RE.test(t)) return [{ type: "confirm.execute" }];
  if (CANCEL_RE.test(t)) return [{ type: "confirm.cancel" }];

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

  // Expense: "chi 45k ăn phở" / "tiêu 50k cafe momo"
  const spend = t.match(/^(?:chi|tiêu|mua)\s+(.+)$/i);
  if (spend) {
    const rest = spend[1].trim();
    const amount = extractAmount(rest, true);
    if (amount && amount > 0) {
      const desc = rest
        .replace(amountToken(rest, true) ?? "", " ")
        .replace(/\s+/g, " ")
        .trim() || "Chi tiêu";
      const walletHint = rest.match(/\b(momo|zalopay|tiền\s*mặt|tm|banking|vcb|tpbank)\b/i)?.[1];
      return [{
        type: "expense.create",
        amount,
        description: desc,
        wallet: walletHint,
        category: guessCategory(desc),
      }];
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

  // Remember (require colon / "rằng" / "giúp" so "nhớ em" stays chat)
  const mem = t.match(/^(?:nhớ\s*(?:rằng|giúp(?:\s*em)?\s*[:：]?|[:：])|remember\s*[:：]?)\s*(.+)$/i);
  if (mem) return [{ type: "memory.add", text: mem[1].trim() }];

  // Forget
  const forget = t.match(/^(?:quên\s*(?:đi)?\s*[:：]?|forget\s*[:：]?)\s*(.+)$/i);
  if (forget && !/^(?:đi|em|anh|mất|rồi)/i.test(forget[1].trim())) {
    return [{ type: "memory.forget", query: forget[1].trim() }];
  }

  // Clip
  const clip = t.match(/^(?:copy|clip|coppy)\s*[:：]?\s*(.+)$/i);
  if (clip) return [{ type: "clip.add", text: clip[1].trim() }];

  // Note search: "tìm ghi chú ..." / "checknote ..."
  const noteSearch = t.match(/^(?:tìm\s*ghi\s*chú|checknote|search\s*note)\s*[:：]?\s*(.+)$/i);
  if (noteSearch) return [{ type: "note.search", query: noteSearch[1].trim() }];

  // Note: "ghi chú ..." / "note ..."
  const note = t.match(/^(?:ghi\s*chú|note)\s*[:：]?\s*(.+)$/i);
  if (note) return [{ type: "note.create", text: note[1].trim() }];

  // Todo create: "nhắc ..." / "todo ..." — when resolved in resolveActions with real tz
  const todo = t.match(/^(?:nhắc(?:\s*em)?|todo|việc)\s*[:：]?\s*(.+)$/i);
  if (todo && !/danh\s*sách|list|check/i.test(t)) {
    return [{ type: "todo.create", title: todo[1].trim(), when: null }];
  }

  const narrative = looseSpendAction(t);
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
    `Bạn có toàn quyền phân tích và ghi. Tin tường thuật chi tiêu vẫn là thao tác, không cần chữ "ghi"/"chi": ` +
    `"10k tiền mua nước", "cafe 35k", "vừa mua nước 10 nghìn", "hết 20k gửi xe" → expense.create.\n` +
    `Chỉ trả {"actions":[]} khi là câu hỏi, chào hỏi, hoặc trò chuyện (có "?", "bao nhiêu", "còn không", "tại sao"). Không hỏi lại, không bảo người dùng tự kiểm tra sổ.\n` +
    `category: dùng danh mục có sẵn nếu khớp. Nếu không khớp, đặt tên mới ngắn (2–4 chữ tiếng Việt) — hệ thống tự tạo danh mục đó, đừng ép "Khác" khi nội dung cụ thể.\n` +
    `Các type hợp lệ:\n` +
    `- expense.create {amount, description?, category?, wallet?, date?, merchant?, note?}\n` +
    `- expense.delete {id?|code?|query?}\n` +
    `- expense.update {id?|code?, amount?, description?, category?, wallet?, note?}\n` +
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
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: text.slice(0, 1500) },
      ],
      max_tokens: 280,
    } as any)) as { response?: string };
    const m = (out.response ?? "").match(/\{[\s\S]*\}/);
    if (!m) return [];
    const j = JSON.parse(m[0]) as { actions?: unknown[] };
    if (!Array.isArray(j.actions)) return [];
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
  let actions = heuristicActions(t);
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
  return parseActionsAi(c, t);
}

async function findTodoByQuery(c: Ctx, query?: string, id?: number) {
  if (id) {
    const list = await listTodos(c, "all", 50);
    return list.find((t) => t.id === id) ?? null;
  }
  if (!query?.trim()) return null;
  const q = query.trim().toLowerCase();
  const list = await listTodos(c, "open", 80);
  return list.find((t) => t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q))
    ?? (await listTodos(c, "all", 80)).find((t) => t.title.toLowerCase().includes(q))
    ?? null;
}

async function findNoteByQuery(c: Ctx, query?: string, id?: number) {
  if (id) return getNote(c, id);
  if (!query?.trim()) return null;
  const hits = await listNotes(c, query.trim(), 10);
  if (hits[0]) return getNote(c, hits[0].id);
  return null;
}

async function findExpenseByRef(c: Ctx, id?: number, code?: string, query?: string) {
  if (id) return getExpense(c, id);
  if (code) return getExpense(c, code);
  if (query?.trim()) {
    const q = query.trim().toLowerCase();
    const rows = await listExpenses(c, { limit: 40 });
    return rows.find((e) =>
      e.code.toLowerCase() === q
      || e.description.toLowerCase().includes(q)
      || e.merchant.toLowerCase().includes(q),
    ) ?? null;
  }
  return null;
}

function endOfTodaySec(c: Ctx): number {
  const off = tzOffset(c);
  const loc = localNowParts(c);
  // local midnight tomorrow -> unix
  const [y, m, d] = loc.date.split("-").map(Number);
  const localMidnightTomorrow = Date.UTC(y, m - 1, d + 1, 0, 0, 0) / 1000 - off * 3600;
  return localMidnightTomorrow - 1;
}

const FINANCE_TYPES = new Set([
  "expense.create", "expense.delete", "expense.update",
  "wallet.topup", "wallet.withdraw", "wallet.transfer", "wallet.pay_debt",
  "wallet.reconcile", "wallet.create", "wallet.delete", "budget.set", "life.summary",
]);

export async function executeAction(c: Ctx, action: BotAction): Promise<ActionOutcome> {
  try {
    if (FINANCE_TYPES.has(action.type) && getS(c, "life_enabled") !== "1") {
      return { status: "error", fact: "Sổ chi tiêu đang tắt trong Cài đặt. Bật Life/Finance rồi thử lại nhé." };
    }
    switch (action.type) {
      case "confirm.cancel": {
        const p = await loadPending(c);
        await clearPending(c);
        return p
          ? { status: "cancelled", fact: `Đã hủy thao tác:\n${p.summary || "(đã hủy)"}` }
          : { status: "cancelled", fact: "Không có thao tác nào đang chờ xác nhận." };
      }
      case "confirm.execute": {
        const p = await takePending(c);
        if (!p?.actions?.length) return { status: "need_info", fact: "Không có thao tác nào đang chờ xác nhận." };
        const parts: string[] = [];
        for (const a of p.actions) {
          const r = await executeAction(c, markConfirmed(a));
          parts.push(r.fact);
          if (r.status === "error" || r.status === "need_info") {
            return { status: r.status, fact: parts.join("\n") };
          }
        }
        return { status: "ok", fact: parts.join("\n") };
      }

      case "wallet.topup": {
        if (!(action.amount > 0)) return { status: "need_info", fact: "Anh cho em số tiền cần nạp nhé." };
        const w = await resolveWallet(c, action.wallet, { create: Boolean(action.wallet?.trim()) });
        const { wallets } = await recordTransfer(c, {
          to_wallet_id: w.id,
          amount: action.amount,
          note: action.note || "nạp tiền",
          date: action.date,
        });
        const bal = wallets.find((x) => x.id === w.id);
        return {
          status: "ok",
          fact: `Đã nạp ${fmtVnd(action.amount)} vào ví ${w.name}. Số dư hiện tại: ${fmtVnd(bal?.current_balance ?? 0)}.${freshWallet(w)}`,
        };
      }

      case "wallet.withdraw": {
        if (!(action.amount > 0)) return { status: "need_info", fact: "Anh cho em số tiền cần rút nhé." };
        const w = await resolveWallet(c, action.wallet, { create: Boolean(action.wallet?.trim()) });
        const { wallets } = await recordTransfer(c, {
          from_wallet_id: w.id,
          amount: action.amount,
          note: action.note || "rút tiền",
          date: action.date,
        });
        const bal = wallets.find((x) => x.id === w.id);
        return {
          status: "ok",
          fact: `Đã rút ${fmtVnd(action.amount)} từ ví ${w.name}. Số dư hiện tại: ${fmtVnd(bal?.current_balance ?? 0)}.${freshWallet(w)}`,
        };
      }

      case "wallet.transfer": {
        if (!(action.amount > 0)) return { status: "need_info", fact: "Anh cho em số tiền cần chuyển nhé." };
        if (!action.to && !action.from) {
          return { status: "need_info", fact: "Anh nói rõ chuyển từ ví nào sang ví nào giúp em." };
        }
        const from = await resolveWallet(c, action.from || getS(c, "life_default_wallet") || "tiền mặt", {
          create: Boolean(action.from?.trim()),
        });
        const to = await resolveWallet(c, action.to || getS(c, "life_default_wallet") || "tiền mặt", {
          create: Boolean(action.to?.trim()),
        });
        if (!action.to) {
          return { status: "need_info", fact: "Anh cho em biết chuyển vào ví nào (vd: ngân hàng, momo)." };
        }
        if (from.id === to.id) return { status: "error", fact: "Hai ví trùng nhau, em không chuyển được." };
        const { wallets } = await recordTransfer(c, {
          from_wallet_id: from.id,
          to_wallet_id: to.id,
          amount: action.amount,
          note: action.note || "chuyển ví",
          date: action.date,
        });
        const fb = wallets.find((x) => x.id === from.id);
        const tb = wallets.find((x) => x.id === to.id);
        return {
          status: "ok",
          fact: `Đã chuyển ${fmtVnd(action.amount)} từ ${from.name} sang ${to.name}. `
            + `${from.name}: ${fmtVnd(fb?.current_balance ?? 0)}; ${to.name}: ${fmtVnd(tb?.current_balance ?? 0)}.`
            + freshWallet(from)
            + (to.created && to.id !== from.id ? freshWallet(to) : ""),
        };
      }

      case "wallet.pay_debt": {
        if (!(action.amount > 0)) return { status: "need_info", fact: "Anh cho em số tiền trả nợ nhé (vd: trả nợ VTS 500k bằng tiền mặt)." };
        const walletsAll = await listWalletBalances(c);
        const debtWallets = walletsAll.filter((w) => w.is_debt);
        if (!debtWallets.length) {
          return { status: "error", fact: "Chưa có ví trả sau / ghi nợ nào. Tạo ví nợ trên web rồi thử lại nhé." };
        }
        // Cash source: explicit name, else default non-debt wallet (Tiền mặt).
        let from = action.from
          ? await resolveWallet(c, action.from, { create: true })
          : await resolveWallet(c, getS(c, "life_default_wallet") || "tiền mặt");
        if (from.is_debt) {
          return { status: "need_info", fact: `Ví "${from.name}" là ví nợ — anh chọn ví thường để trả (vd: tiền mặt) nhé.` };
        }
        // Debt target: prefer explicit match among debt wallets; else sole debt wallet; else "vts".
        let to = action.to ? await resolveWallet(c, action.to) : debtWallets[0];
        if (!to.is_debt) {
          const q = (action.to || "vts").toLowerCase();
          const hit =
            debtWallets.find((w) => w.name.toLowerCase().includes(q) || q.includes(w.name.toLowerCase()))
            || (q.includes("vts") ? debtWallets.find((w) => /vts/i.test(w.name)) : undefined)
            || debtWallets.find((w) => /trả\s*sau|ghi\s*nợ/i.test(w.name));
          if (hit) to = hit;
          else {
            return {
              status: "need_info",
              fact: `Ví "${to.name}" không phải ví nợ. Các ví nợ: ${debtWallets.map((w) => w.name).join(", ")}.`,
            };
          }
        }
        const { wallets } = await payDebt(c, {
          from_wallet_id: from.id,
          to_wallet_id: to.id,
          amount: action.amount,
          note: action.note,
          date: action.date,
        });
        const low = Number(getS(c, "life_low_balance_warning")) || 50000;
        const lines = wallets.filter((w) => w.id === from.id || w.id === to.id).map((w) => formatWalletLine(w, low)).join("; ");
        return { status: "ok", fact: `Đã trả nợ ${fmtVnd(action.amount)} từ ${from.name} vào ${to.name}. ${lines}${freshWallet(from)}` };
      }

      case "wallet.reconcile": {
        const w = await resolveWallet(c, action.wallet, { create: Boolean(action.wallet?.trim()) });
        const { diff, wallet } = await reconcileWallet(c, w.id, action.amount);
        return {
          status: "ok",
          fact: `Đã đối soát ví ${wallet.name}: điều chỉnh ${fmtVnd(diff)}, số dư thực tế ${fmtVnd(wallet.current_balance)}.${freshWallet(w)}`,
        };
      }

      case "wallet.create": {
        const name = tidyWalletName(action.name);
        if (!name) return { status: "need_info", fact: "Anh cho em tên ví cần tạo." };
        try {
          const hit = await resolveWallet(c, name, { strict: true });
          return { status: "ok", fact: `Ví ${hit.name} đã có sẵn. Số dư: ${fmtVnd(hit.current_balance)}.` };
        } catch {
          /* not found — create below */
        }
        const w = await createWallet(c, { name, is_debt: Boolean(action.is_debt), initial_balance: 0 });
        return {
          status: "ok",
          fact: `Đã tạo ví ${w.name}${w.is_debt ? " (ví nợ)" : ""}. Số dư: ${fmtVnd(w.current_balance)}.`,
        };
      }

      case "wallet.delete": {
        if (!action.wallet) return { status: "need_info", fact: "Anh cho em biết ví nào cần xóa." };
        const w = await resolveWallet(c, action.wallet, { strict: true });
        if (!action.confirmed) {
          await savePending(c, [{ type: "wallet.delete", wallet: w.name }], `Xóa ví ${w.name}`);
          return {
            status: "need_confirm",
            fact: previewActions([{ type: "wallet.delete", wallet: w.name }]),
          };
        }
        const res = await deleteWallet(c, w.id);
        if (!res.ok) return { status: "error", fact: res.error || "Không xóa được ví." };
        return { status: "ok", fact: `Đã xóa ví ${w.name}.` };
      }

      case "expense.create": {
        if (!(action.amount > 0)) return { status: "need_info", fact: "Anh cho em số tiền chi nhé." };
        const w = await resolveWallet(c, action.wallet, { create: Boolean(action.wallet?.trim()) });
        const desc = (action.description || action.category || "Chi tiêu").trim();
        const explicit = action.category ? normalizeCategory(action.category) : "";
        const guessed = guessCategory(desc);
        const category = explicit && explicit !== "Khác" ? explicit : guessed;
        const [created] = await createExpenses(c, [{
          amount: action.amount,
          description: desc,
          category,
          wallet_id: w.id,
          date: action.date,
          merchant: action.merchant,
          note: action.note,
          source: "telegram",
        }]);
        const bal = await listWalletBalances(c);
        const wb = bal.find((x) => x.id === w.id);
        const catName = created?.category || category;
        const isNew = catName && !(EXPENSE_CATEGORIES as readonly string[]).includes(catName);
        return {
          status: "ok",
          fact: `Đã ghi chi ${created?.code ?? ""}: ${desc} ${fmtVnd(action.amount)} từ ví ${w.name}`
            + (catName ? (isNew ? `. Đã tạo danh mục mới "${catName}"` : ` (${catName})`) : "")
            + `. Số dư ${w.name}: ${fmtVnd(wb?.current_balance ?? 0)}.${freshWallet(w)}`,
        };
      }

      case "expense.delete": {
        const row = await findExpenseByRef(c, action.id, action.code, action.query);
        if (!row) return { status: "need_info", fact: "Em không tìm thấy khoản chi đó. Anh cho mã CT-… hoặc mô tả rõ hơn nhé." };
        if (!action.confirmed) {
          const del: BotAction = { type: "expense.delete", id: row.id, code: row.code };
          await savePending(c, [del], `Xóa ${row.code} ${row.description} ${fmtVnd(row.amount)}`);
          return {
            status: "need_confirm",
            fact: previewActions([del]) + `\n(${row.description} · ${fmtVnd(row.amount)} · ${row.wallet_name})`,
          };
        }
        await deleteExpense(c, row.id);
        return { status: "ok", fact: `Đã xóa khoản chi ${row.code} — ${row.description} ${fmtVnd(row.amount)}.` };
      }

      case "expense.update": {
        const row = await findExpenseByRef(c, action.id, action.code);
        if (!row) return { status: "need_info", fact: "Em không tìm thấy khoản chi cần sửa." };
        let walletId = row.wallet_id;
        if (action.wallet) walletId = (await resolveWallet(c, action.wallet, { create: true })).id;
        const updated = await updateExpense(c, row.id, {
          amount: action.amount,
          description: action.description,
          category: action.category,
          wallet_id: walletId,
          note: action.note,
        });
        if (!updated) return { status: "error", fact: "Không cập nhật được khoản chi." };
        return {
          status: "ok",
          fact: `Đã cập nhật ${updated.code}: ${updated.description} ${fmtVnd(updated.amount)} (${updated.wallet_name}).`,
        };
      }

      case "budget.set": {
        const val = Math.max(0, Math.round(action.amount));
        await setS(c, "life_monthly_budget", String(val));
        return { status: "ok", fact: `Đã đặt ngân sách tháng: ${fmtVnd(val)}.` };
      }

      case "life.summary": {
        const s = await getLifeSummary(c);
        const total = calcNetBalance(s.wallets);
        const wLines = s.wallets.map((w) => formatWalletLine(w, s.low_balance_warning)).join(" | ");
        return {
          status: "ok",
          fact: `Tổng số dư ròng: ${fmtVnd(total)}. Ví: ${wLines}. `
            + `Chi tháng ${s.month}: ${fmtVnd(s.month_spent)} (${s.month_tx_count} GD), hôm nay: ${fmtVnd(s.today_spent)}`
            + (s.monthly_budget > 0 ? `, ngân sách: ${fmtVnd(s.monthly_budget)}` : "") + ".",
        };
      }

      case "todo.create": {
        const title = action.title.trim();
        if (!title) return { status: "need_info", fact: "Anh cho em biết việc cần nhắc là gì nhé." };
        const off = tzOffset(c);
        let due: number | null = null;
        if (action.when) {
          due = parseLocalFull(action.when, off);
        }
        const todo = await createTodo(c, {
          title,
          body: action.body,
          due_ts: due,
          remind_ts: due,
          priority: action.priority,
        });
        const whenTxt = todo.due_ts ? ` lúc ${fmtLocal(todo.due_ts, off)}` : "";
        return { status: "ok", fact: `Đã tạo việc #${todo.id}: ${todo.title}${whenTxt}.` };
      }

      case "todo.done": {
        const t = await findTodoByQuery(c, action.query, action.id);
        if (!t) return { status: "need_info", fact: "Em không tìm thấy việc đó." };
        await updateTodo(c, t.id, { done: true });
        return { status: "ok", fact: `Đã đánh dấu xong việc #${t.id}: ${t.title}.` };
      }

      case "todo.delete": {
        const t = await findTodoByQuery(c, action.query, action.id);
        if (!t) return { status: "need_info", fact: "Em không tìm thấy việc cần xóa." };
        await deleteTodo(c, t.id);
        return { status: "ok", fact: `Đã xóa việc #${t.id}: ${t.title}.` };
      }

      case "todo.list": {
        const filter = action.filter ?? "open";
        const todos = await listTodos(c, filter, 15, endOfTodaySec(c));
        if (!todos.length) return { status: "ok", fact: `Không có việc nào (${filter}).` };
        const off = tzOffset(c);
        const lines = todos.map((t) => {
          const due = t.due_ts ? ` — ${fmtLocal(t.due_ts, off)}` : "";
          return `#${t.id} ${t.done ? "[x]" : "[ ]"} ${t.title}${due}`;
        });
        return { status: "ok", fact: `Danh sách việc (${filter}):\n` + lines.join("\n") };
      }

      case "note.create": {
        const parsed = await aiParseNote(c, action.text);
        const n = await createNote(c, parsed.title, parsed.body, [], {
          kind: parsed.kind,
          color: parsed.color,
          pinned: parsed.pinned,
        });
        return {
          status: "ok",
          fact: `Đã lưu ghi chú #${n.id}: ${noteTitle(n.title, n.body)}` + (n.kind === "checklist" ? " (checklist)" : "") + ".",
        };
      }

      case "note.update": {
        const n = await findNoteByQuery(c, action.query, action.id);
        if (!n) return { status: "need_info", fact: "Em không tìm thấy ghi chú cần sửa." };
        const patch: { title?: string; body?: string } = {};
        if (action.title) patch.title = action.title;
        if (action.text) {
          const parsed = await aiParseNote(c, action.text);
          patch.title = action.title ?? (parsed.title || n.title);
          patch.body = parsed.body;
        }
        const updated = await updateNote(c, n.id, patch);
        return {
          status: "ok",
          fact: `Đã cập nhật ghi chú #${n.id}: ${noteTitle(updated?.title ?? n.title, updated?.body ?? n.body)}.`,
        };
      }

      case "note.delete": {
        const n = await findNoteByQuery(c, action.query, action.id);
        if (!n) return { status: "need_info", fact: "Em không tìm thấy ghi chú cần xóa." };
        await deleteNote(c, n.id);
        return { status: "ok", fact: `Đã xóa ghi chú #${n.id}: ${noteTitle(n.title, n.body)}.` };
      }

      case "note.search": {
        const hits = await searchNotes(c, action.query).catch(async () => {
          const rows = await listNotes(c, action.query, 5);
          return rows.map((n) => ({ note_id: n.id, title: n.title, text: n.body.slice(0, 200), score: 1 }));
        });
        if (!hits.length) {
          const rows = await listNotes(c, action.query, 5);
          if (!rows.length) return { status: "ok", fact: `Không thấy ghi chú khớp "${action.query}".` };
          return {
            status: "ok",
            fact: "Ghi chú liên quan:\n" + rows.map((n) => `#${n.id} ${noteTitle(n.title, n.body)}`).join("\n"),
          };
        }
        return {
          status: "ok",
          fact: "Ghi chú liên quan:\n" + hits.slice(0, 5).map((h) => `#${h.note_id} [${h.title}] ${h.text.slice(0, 160)}`).join("\n"),
        };
      }

      case "memory.add": {
        const added = await addMemories(c, [action.text], "manual");
        if (!added.length) return { status: "ok", fact: "Em đã nhớ ý đó rồi (trùng với trí nhớ cũ)." };
        return { status: "ok", fact: `Đã nhớ: ${added[0].text}` };
      }

      case "memory.forget": {
        if (action.id) {
          const ok = await deleteMemory(c, action.id);
          return ok
            ? { status: "ok", fact: `Đã quên trí nhớ #${action.id}.` }
            : { status: "error", fact: "Không tìm thấy trí nhớ đó." };
        }
        const q = (action.query ?? "").toLowerCase();
        if (!q) return { status: "need_info", fact: "Anh nói em quên điều gì giúp em." };
        const all = await listMemories(c);
        const hit = all.find((m) => m.text.toLowerCase().includes(q));
        if (!hit) return { status: "ok", fact: `Em không thấy trí nhớ nào khớp "${action.query}".` };
        await deleteMemory(c, hit.id);
        return { status: "ok", fact: `Đã quên: ${hit.text}` };
      }

      case "clip.add": {
        const clip = await addClip(c, action.text, "telegram");
        if (!clip) return { status: "need_info", fact: "Nội dung clipboard trống." };
        return { status: "ok", fact: `Đã lưu clipboard #${clip.id} (${clip.text.slice(0, 80)}${clip.text.length > 80 ? "…" : ""}).` };
      }

      default:
        return { status: "error", fact: "Em chưa hỗ trợ thao tác này." };
    }
  } catch (e) {
    console.error("executeAction", action.type, e);
    return { status: "error", fact: (e as Error).message || "Có lỗi khi thực hiện thao tác." };
  }
}

export async function executeActions(c: Ctx, actions: BotAction[]): Promise<ActionOutcome[]> {
  const out: ActionOutcome[] = [];
  for (const a of actions) out.push(await executeAction(c, a));
  return out;
}

// ---- Asking only for what is missing ("chuyển 100k" → "từ ví nào sang ví nào anh?") ----

const SLOT_KEY = "pending_bot_slot";
const SLOT_TTL_SEC = 180;

type MoneySlot = {
  type: "wallet.transfer" | "wallet.topup" | "wallet.withdraw" | "wallet.pay_debt" | "expense.create";
  amount?: number;
  from?: string;
  to?: string;
  wallet?: string;
  description?: string;
  exp: number;
};

const SLOT_VERB: Record<MoneySlot["type"], string> = {
  "wallet.transfer": "chuyển tiền",
  "wallet.topup": "nạp tiền",
  "wallet.withdraw": "rút tiền",
  "wallet.pay_debt": "trả nợ",
  "expense.create": "ghi chi tiêu",
};

function walletAfter(t: string, words: string): string | undefined {
  const m = t.match(new RegExp(`(?:^|\\s)(?:${words})\\s+(?:ví\\s+)?(.+?)(?=\\s+(?:từ|sang|qua|đến|tới|vào|vô|bằng|dùng)\\s|\\s*$)`, "i"));
  const name = m ? cleanWalletName(m[1]) : "";
  return name && !findAmount(name) ? name : undefined;
}

/** Read a money request the parser could not complete into a partial slot. */
export function startSlot(t: string): MoneySlot | null {
  const type: MoneySlot["type"] | null =
    /trả\s*nợ/i.test(t) ? "wallet.pay_debt"
    : /chuyển/i.test(t) ? "wallet.transfer"
    : /(?:^|\s)(?:nạp|cộng)(?:\s|$)|^thêm\s+\d/i.test(t) ? "wallet.topup"
    : /(?:^|\s)rút(?:\s|$)/i.test(t) ? "wallet.withdraw"
    : /^(?:chi|tiêu|mua)(?:\s|$)/i.test(t) ? "expense.create"
    : null;
  if (!type) return null;
  const slot: MoneySlot = { type, exp: now() + SLOT_TTL_SEC };
  slot.amount = findAmount(t, { bareMeansK: type === "expense.create" })?.value;
  if (type === "wallet.transfer" || type === "wallet.pay_debt") {
    slot.from = walletAfter(t, "từ|bằng|dùng");
    slot.to = type === "wallet.pay_debt" ? walletAfter(t, "nợ") : walletAfter(t, "sang|qua|đến|tới|vào|vô");
  } else if (type !== "expense.create") {
    slot.wallet = walletAfter(t, "vào|vô|từ|ở");
  } else {
    const token = amountToken(t, true);
    const desc = (token ? t.replace(token, " ") : t).replace(/^(?:chi|tiêu|mua)\s+/i, "").replace(/\s+/g, " ").trim();
    if (desc) slot.description = desc;
  }
  return slot;
}

export function slotMissing(s: MoneySlot): ("amount" | "from" | "to" | "wallet" | "description")[] {
  const out: ("amount" | "from" | "to" | "wallet" | "description")[] = [];
  if (!s.amount) out.push("amount");
  if (s.type === "wallet.transfer" || s.type === "wallet.pay_debt") {
    if (!s.from) out.push("from");
    if (!s.to) out.push("to");
  } else if (s.type === "expense.create") {
    if (!s.description) out.push("description");
  } else if (!s.wallet) out.push("wallet");
  return out;
}

function slotAction(s: MoneySlot): BotAction {
  const amount = s.amount!;
  switch (s.type) {
    case "wallet.transfer": return { type: s.type, amount, from: s.from, to: s.to };
    case "wallet.pay_debt": return { type: s.type, amount, from: s.from, to: s.to };
    case "wallet.topup": return { type: s.type, amount, wallet: s.wallet };
    case "wallet.withdraw": return { type: s.type, amount, wallet: s.wallet };
    case "expense.create":
      return { type: s.type, amount, description: s.description, category: guessCategory(s.description ?? "") };
  }
}

async function askSlot(c: Ctx, slot: MoneySlot): Promise<ManageResult> {
  const missing = slotMissing(slot);
  await setS(c, SLOT_KEY, JSON.stringify(slot));
  const amt = slot.amount ? ` ${fmtVnd(slot.amount)}` : "";
  const ask =
    missing.includes("amount") ? `${SLOT_VERB[slot.type][0].toUpperCase()}${SLOT_VERB[slot.type].slice(1)} bao nhiêu vậy anh?`
    : missing.includes("from") && missing.includes("to") ? `Chuyển${amt} từ ví nào sang ví nào anh?`
    : missing.includes("from") ? `Lấy${amt} từ ví nào vậy anh?`
    : missing.includes("to") ? (slot.type === "wallet.pay_debt" ? `Trả${amt} cho khoản nợ nào anh?` : `Chuyển${amt} sang ví nào anh?`)
    : missing.includes("wallet") ? `${slot.type === "wallet.withdraw" ? "Rút" : "Nạp"}${amt} ${slot.type === "wallet.withdraw" ? "từ" : "vào"} ví nào anh?`
    : `Khoản${amt} này là tiền gì vậy anh?`;
  const facts = `Anh muốn ${SLOT_VERB[slot.type]}${amt}. Còn thiếu: ${missing.join(", ")}. Câu hỏi gợi ý: ${ask}`;
  return { outcomes: [{ status: "need_info", fact: ask }], facts: ask, missing: facts };
}

/** A short reply while a slot waits fills it; anything else drops the slot and is handled normally. */
async function fillSlot(c: Ctx, text: string): Promise<ManageResult | null> {
  const raw = (c.s[SLOT_KEY] ?? "").trim();
  if (!raw) return null;
  let slot: MoneySlot;
  try { slot = JSON.parse(raw) as MoneySlot; } catch { await delS(c, SLOT_KEY); return null; }
  const t = normalizeManageText(text);
  if (slot.exp < now() || t.length > 80) { await delS(c, SLOT_KEY); return null; }
  if (CANCEL_RE.test(t)) {
    await delS(c, SLOT_KEY);
    return { outcomes: [{ status: "cancelled", fact: "Anh bảo thôi, em không ghi." }], facts: "Anh bảo thôi, em không ghi." };
  }

  const missing = slotMissing(slot);
  let changed = false;
  if (missing.includes("amount")) {
    const a = findAmount(t, { bareMeansK: true });
    if (a) { slot.amount = a.value; changed = true; }
  }
  const wallets = await listWalletBalances(c).catch(() => []);
  const known = (name: string) => (wallets.length ? matchWallet(wallets, name)?.name : undefined);
  if (missing.includes("from") || missing.includes("to")) {
    const from = walletAfter(t, "từ|bằng|dùng");
    const to = walletAfter(t, slot.type === "wallet.pay_debt" ? "nợ|cho" : "sang|qua|đến|tới|vào|vô");
    if (from && missing.includes("from")) { slot.from = from; changed = true; }
    if (to && missing.includes("to")) { slot.to = to; changed = true; }
    // "tiền mặt sang momo" / just "momo"
    const pair = t.match(/^(?:ví\s+)?(.+?)\s+(?:sang|qua|đến|tới|vào|vô)\s+(?:ví\s+)?(.+)$/i);
    if (!from && !to && pair && missing.includes("from") && missing.includes("to")) {
      slot.from = cleanWalletName(pair[1]); slot.to = cleanWalletName(pair[2]); changed = true;
    } else if (!from && !to) {
      const one = known(t.replace(/^(?:ví\s+)/i, ""));
      const gap = slotMissing(slot).find((m) => m === "from" || m === "to");
      if (one && gap) { slot[gap] = one; changed = true; }
    }
  }
  if (missing.includes("wallet")) {
    const w = walletAfter(t, "vào|vô|từ|ở") ?? known(t.replace(/^(?:ví\s+)/i, ""));
    if (w) { slot.wallet = w; changed = true; }
  }
  if (missing.includes("description") && !changed && /\p{L}{2,}/u.test(t) && !findAmount(t)) {
    slot.description = t.replace(/^(?:là\s+)?(?:tiền\s+)?/i, "").trim();
    changed = Boolean(slot.description);
  }

  if (!changed) { await delS(c, SLOT_KEY); return null; }
  if (slotMissing(slot).length) return askSlot(c, slot);
  await delS(c, SLOT_KEY);
  const outcomes = await executeActions(c, [slotAction(slot)]);
  return { outcomes, facts: outcomes.map((o) => o.fact).join("\n") };
}

/**
 * Main entry: try to manage from a user message.
 * Spend and other writes run immediately. Deletes still wait for confirm.
 * Returns null when the message is ordinary chat.
 */
export async function tryManageMessage(c: Ctx, text: string): Promise<ManageResult | null> {
  const t = text.trim();
  if (!t) return null;

  const filled = await fillSlot(c, t);
  if (filled) return filled;

  const pending = await loadPending(c);
  if (pending && (CONFIRM_RE.test(t) || CANCEL_RE.test(t))) {
    const actions = heuristicActions(t);
    const outcomes = await executeActions(c, actions);
    return { outcomes, facts: outcomes.map((o) => o.fact).join("\n") };
  }

  const quick = heuristicActions(normalizeManageText(t)).filter(
    (a) => a.type !== "confirm.execute" && a.type !== "confirm.cancel",
  );
  if (!looksLikeManage(t) && !pending && !quick.length) return null;

  const actions = await resolveActions(c, t);
  if (!actions.length) {
    // A money verb with a piece missing: keep what we got and ask only for the rest.
    const slot = startSlot(normalizeManageText(t));
    if (slot) return askSlot(c, slot);
    return null;
  }

  const isConfirm = actions.every((a) => a.type === "confirm.execute" || a.type === "confirm.cancel");
  if (!isConfirm && pending) await clearPending(c);

  // User already stated the request in chat → execute immediately (no second confirm).
  // Destructive deletes still stage need_confirm via confirmed flag inside executeActions.
  const outcomes = await executeActions(c, actions);
  const needConfirm = outcomes.some((o) => o.status === "need_confirm");
  return {
    outcomes,
    facts: outcomes.map((o) => o.fact).join("\n"),
    needConfirm: needConfirm || undefined,
    readonly: actions.every((a) => READONLY_TYPES.has(a.type)) || undefined,
  };
}

/** Inline `ax:y` / `ax:n` — confirm or cancel staged manage actions. */
export async function handleActionConfirmCallback(
  c: Ctx,
  act: "y" | "n",
  msg?: { chat_id: number; message_id: number },
  answer: (toast: string) => Promise<void> = async () => {},
): Promise<string> {
  // Claim first: a second tap finds nothing instead of running the actions again.
  const pending = await takePending(c);
  if (!pending?.actions?.length) {
    await answer("Cái này em xử lý rồi nha");
    await editCard(c, msg, "Cái này em xử lý rồi, hoặc đã quá hạn rồi anh.");
    return "Đã xử lý";
  }

  if (act === "n") {
    await answer("Đã hủy");
    await editCard(c, msg, await sayResult(c, "done", "Anh bảo hủy, em không ghi gì cả.", "Ừ, em hủy rồi, không ghi gì nha."));
    return "Đã hủy";
  }

  await answer("Em ghi đây");
  const parts: string[] = [];
  for (const a of pending.actions) {
    const r = await executeAction(c, markConfirmed(a));
    parts.push(r.fact);
  }
  const fact = parts.join("\n");
  await editCard(c, msg, await sayResult(c, "done", fact, fact));
  return "Đã xác nhận";
}
