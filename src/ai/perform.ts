// Carrying out one action on the ledger, todos, notes, memory or clipboard.

import { addClip } from "../clips";
import { Ctx, delS, getS, setS, takeS, tzOffset } from "../config";
import { createExpenses, deleteExpense, getExpense, listExpenses, updateExpense } from "../life/expenses";
import { budgetWarning, getLifeSummary } from "../life/stats";
import { EXPENSE_CATEGORIES, fmtVnd, localNowParts, normalizeCategory } from "../life/types";
import {
  calcNetBalance, deleteWallet, formatWalletLine, listWalletBalances, payDebt, createWallet,
  reconcileWallet, recordTransfer, resolveWallet, tidyWalletName, UnknownWalletError,
} from "../life/wallets";
import { createNote, deleteNote, getNote, listNotes, noteTitle, updateNote } from "../notes";
import { fmtLocal, parseLocalFull } from "../timeutil";
import { createTodo, deleteTodo, getTodo, listTodos, updateTodo } from "../todos";
import { now } from "../utils";
import { BotAction, ActionOutcome, isMutatingAction, previewActions } from "./actionTypes";
import { addMemories, deleteMemory, listMemories } from "./memory";
import { resolveDate } from "./money";
import { aiParseNote } from "./parse";
import { searchNotes } from "./rag";
import { foldVn } from "./typo";
import { guessCategory } from "./understand";

const PENDING_KEY = "pending_bot_action";
const PENDING_TTL_SEC = 180;

type PendingPayload = { exp: number; actions: BotAction[]; summary: string };

export async function loadPending(c: Ctx): Promise<PendingPayload | null> {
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
export async function takePending(c: Ctx): Promise<PendingPayload | null> {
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

export async function clearPending(c: Ctx) {
  await delS(c, PENDING_KEY);
}

function freshWallet(w: { created?: boolean; name: string }): string {
  return w.created ? ` Đã tạo ví mới "${w.name}" (0đ).` : "";
}

export function markConfirmed(a: BotAction): BotAction {
  if (a.type === "expense.delete" || a.type === "wallet.delete") return { ...a, confirmed: true };
  return a;
}

async function findTodoByQuery(c: Ctx, query?: string, id?: number) {
  if (id) return getTodo(c, id);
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

async function findExpenseByRef(c: Ctx, ref: { id?: number; code?: string; query?: string; was?: number }) {
  if (ref.id) return getExpense(c, ref.id);
  if (ref.code) return getExpense(c, ref.code);
  const q = foldVn(ref.query ?? "");
  if (!q && !ref.was) return null;
  const rows = (await listExpenses(c, { limit: 100 })).filter((e) => !ref.was || e.amount === ref.was);
  if (!q || /^(?:vua (?:roi|ghi|xong)|gan nhat|moi nhat|cuoi(?: cung)?)$/.test(q)) {
    return rows.sort((a, b) => b.id - a.id)[0] ?? null;
  }
  return rows.find((e) => e.code.toLowerCase() === q || foldVn(e.description).includes(q) || foldVn(e.merchant).includes(q)) ?? null;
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

export async function executeAction(c: Ctx, input: BotAction): Promise<ActionOutcome> {
  const r = await perform(c, input);
  if (r.status === "ok" && isMutatingAction(input)) await c.wrote?.(r.fact);
  return r;
}

async function perform(c: Ctx, input: BotAction): Promise<ActionOutcome> {
  // "hôm qua", "ngày 12/12" or whatever the model wrote → a real date, else today.
  const action: BotAction = "date" in input && input.date
    ? { ...input, date: resolveDate(input.date, localNowParts(c).date) }
    : input;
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
        // Money can only leave a wallet that exists: ask instead of guessing or inventing one.
        const w = await resolveWallet(c, action.wallet, { strict: true });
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
          strict: Boolean(action.from?.trim()),
        });
        if (!action.to) {
          return { status: "need_info", fact: "Anh cho em biết chuyển vào ví nào (vd: ngân hàng, momo)." };
        }
        const to = await resolveWallet(c, action.to, { create: true });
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
          ? await resolveWallet(c, action.from, { strict: true })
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
        // Same name only: "Techcombank" is a new wallet even though "bank" is an alias of another one.
        const hit = (await listWalletBalances(c)).find((x) => foldVn(x.name) === foldVn(name));
        if (hit) return { status: "ok", fact: `Ví ${hit.name} đã có sẵn. Số dư: ${fmtVnd(hit.current_balance)}.` };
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
            + (created && created.date !== localNowParts(c).date ? ` ngày ${created.date.split("-").reverse().join("/")}` : "")
            + (catName ? (isNew ? `. Đã tạo danh mục mới "${catName}"` : ` (${catName})`) : "")
            + `. Số dư ${w.name}: ${fmtVnd(wb?.current_balance ?? 0)}.${freshWallet(w)}`
            + (created ? await budgetWarning(c, created) : ""),
        };
      }

      case "expense.delete": {
        const row = await findExpenseByRef(c, action);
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
        const row = await findExpenseByRef(c, action);
        if (!row) return { status: "need_info", fact: "Em không tìm thấy khoản chi cần sửa. Anh cho mã CT-… hoặc mô tả rõ hơn nhé." };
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
    if (e instanceof UnknownWalletError) return askOtherWallet(c, action, e.message);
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

export const SLOT_KEY = "pending_bot_slot";
export const SLOT_TTL_SEC = 180;

export type MoneySlot = {
  type: "wallet.transfer" | "wallet.topup" | "wallet.withdraw" | "wallet.pay_debt" | "expense.create";
  amount?: number;
  from?: string;
  to?: string;
  wallet?: string;
  description?: string;
  date?: string;
  exp: number;
};

/** The wallet to take money from does not exist: keep the rest of the request, a short reply ("momo") completes it. */
async function askOtherWallet(c: Ctx, a: BotAction, why: string): Promise<ActionOutcome> {
  if (a.type === "wallet.withdraw" || a.type === "wallet.transfer" || a.type === "wallet.pay_debt") {
    const slot: MoneySlot = a.type === "wallet.withdraw"
      ? { type: a.type, amount: a.amount, date: a.date, exp: now() + SLOT_TTL_SEC }
      : { type: a.type, amount: a.amount, to: a.to, date: a.date, exp: now() + SLOT_TTL_SEC };
    await setS(c, SLOT_KEY, JSON.stringify(slot));
    return { status: "need_info", fact: `${why} Anh lấy từ ví nào?` };
  }
  return { status: "need_info", fact: why };
}
