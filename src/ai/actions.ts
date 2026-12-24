import { Ctx, delS, setS } from "../config";
import { countAmounts, findAmount, fmtVnd } from "../life/types";
import { listWalletBalances, matchWallet } from "../life/wallets";
import { editCard } from "../telegram";
import { now } from "../utils";
import { BotAction, ManageResult, READONLY_TYPES } from "./actionTypes";
import { sayResult } from "./chat";
import { hasSpendVerb, isAccented, isMoneyChat } from "./money";
import {
  loadPending, takePending, clearPending, markConfirmed, executeAction, executeActions, SLOT_KEY,
  SLOT_TTL_SEC, MoneySlot,
} from "./perform";
import { normalizeManageText } from "./typo";
import {
  looksLikeManage, CONFIRM_RE, CANCEL_RE, amountToken, cleanWalletName, guessCategory, heuristicActions,
  resolveActions,
} from "./understand";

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
    case "wallet.transfer": return { type: s.type, amount, from: s.from, to: s.to, date: s.date };
    case "wallet.pay_debt": return { type: s.type, amount, from: s.from, to: s.to, date: s.date };
    case "wallet.topup": return { type: s.type, amount, wallet: s.wallet };
    case "wallet.withdraw": return { type: s.type, amount, wallet: s.wallet, date: s.date };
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

  const quick = heuristicActions(t).filter(
    (a) => a.type !== "confirm.execute" && a.type !== "confirm.cancel",
  );
  if (!quick.length && ((countAmounts(t) > 0 && isMoneyChat(t)) || (!looksLikeManage(t) && !pending))) return null;

  const actions = await resolveActions(c, t);
  if (!actions.length) {
    // A money verb with a piece missing: keep what we got and ask only for the rest.
    if (countAmounts(t) > 1 && hasSpendVerb(t, isAccented(t))) {
      const ask = "Em thấy nhiều số tiền trong một tin. Anh tách từng khoản bằng dấu phẩy giúp em nha.";
      return { outcomes: [{ status: "need_info", fact: ask }], facts: ask, missing: `Tin có nhiều số tiền, chưa rõ từng khoản. Câu hỏi gợi ý: ${ask}` };
    }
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
