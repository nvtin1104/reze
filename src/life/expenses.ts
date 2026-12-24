import { dropExpenseIndex, indexExpense } from "../ai/rag";
import { Ctx } from "../config";
import { now } from "../utils";
import { EXPENSE_CATEGORIES, codeFor, ExpenseRow, lastCodeNumber, localNowParts, normalizeCategory } from "./types";

export type NewExpenseInput = {
  date?: string;
  time?: string;
  category?: string;
  description: string;
  qty?: number;
  unit?: string;
  amount: number;
  wallet_id: number;
  merchant?: string;
  source?: string;
  file_id?: number | null;
  note?: string;
};

export async function findDuplicateExpenses(
  c: Ctx,
  items: { date: string; amount: number; description: string; merchant?: string }[],
): Promise<ExpenseRow[]> {
  const dups: ExpenseRow[] = [];
  for (const it of items) {
    const { results } = await c.env.DB.prepare(
      `SELECT e.*, w.name AS wallet_name FROM expenses e JOIN wallets w ON w.id = e.wallet_id
       WHERE e.deleted_ms IS NULL AND e.date = ? AND e.amount = ?`,
    )
      .bind(it.date, Math.round(it.amount))
      .all<ExpenseRow>();
    const target = `${it.description} ${it.merchant ?? ""}`.toLowerCase();
    for (const r of results) {
      const existing = `${r.description} ${r.merchant}`.toLowerCase();
      if (existing.includes(it.description.toLowerCase()) || target.includes(r.description.toLowerCase())) {
        dups.push(r);
      }
    }
  }
  return dups;
}

/**
 * Save expenses in one transaction: a receipt is stored whole or not at all.
 * `also` adds statements that must succeed or fail together with them (they get the new codes).
 */
export async function createExpenses(
  c: Ctx,
  items: NewExpenseInput[],
  also?: (codes: string[]) => D1PreparedStatement[],
): Promise<ExpenseRow[]> {
  if (!items.length) return [];
  let ids: number[] = [];
  for (let attempt = 1; ; attempt++) {
    const { codes, stmts } = await expenseInserts(c, items);
    try {
      const res = await c.env.DB.batch([...stmts, ...(also?.(codes) ?? []), ...(c.mark?.() ?? [])]);
      ids = res.slice(0, stmts.length).map((r) => r.meta.last_row_id as number);
      break;
    } catch (e) {
      // Another message took the same code in between: number them again.
      if (attempt >= 8 || !/UNIQUE constraint failed: expenses\.code/i.test(String((e as Error)?.message ?? e))) throw e;
    }
  }

  const created: ExpenseRow[] = [];
  for (const id of ids) {
    const row = await getExpense(c, id);
    if (!row) continue;
    created.push(row);
    const idx = indexExpense(c, row).catch((e) => console.error("indexExpense", e));
    if (c.bg) c.bg(idx); else await idx;
  }
  return created;
}

async function expenseInserts(c: Ctx, items: NewExpenseInput[]): Promise<{ codes: string[]; stmts: D1PreparedStatement[] }> {
  const loc = localNowParts(c);
  const ts = now();
  const firstDate = items[0].date || loc.date;
  const receiptCode = items.length > 1 ? codeFor("HD", firstDate, (await lastCodeNumber(c, "receipt_code", "HD", firstDate)) + 1) : "";
  const last = new Map<string, number>();
  const codes: string[] = [];
  const stmts: D1PreparedStatement[] = [];

  for (const item of items) {
    const date = item.date || loc.date;
    const n = (last.get(date) ?? (await lastCodeNumber(c, "code", "CT", date))) + 1;
    last.set(date, n);
    const code = codeFor("CT", date, n);
    const qty = item.qty && item.qty > 0 ? item.qty : 1;
    const amount = Math.round(Math.abs(item.amount));
    codes.push(code);
    stmts.push(c.env.DB.prepare(
      `INSERT INTO expenses(code,date,time,category,description,qty,unit,unit_price,amount,wallet_id,merchant,receipt_code,source,file_id,note,ts)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      code,
      date,
      item.time ?? loc.time,
      normalizeCategory(item.category),
      item.description.trim(),
      qty,
      (item.unit || "lần").trim(),
      Math.round(amount / qty),
      amount,
      item.wallet_id,
      (item.merchant ?? "").trim(),
      receiptCode,
      item.source ?? "text",
      item.file_id ?? null,
      (item.note ?? "").trim(),
      ts,
    ));
  }
  return { codes, stmts };
}

// ---------- debt repayments: one expense (cash out) + one transfer (debt down) ----------

/** `transfer_group` of the transfer that belongs to the repayment expense `code`. */
export const debtGroup = (code: string) => `debt:${code}`;

/**
 * Rows saved before the group existed are recognised by what payDebt wrote on both:
 * same day, amount and note, within seconds of each other.
 */
const SAME_PAYMENT = `(t.transfer_group = 'debt:' || e.code
  OR (t.transfer_group = '' AND t.amount = e.amount AND t.date = e.date AND t.note = e.note AND ABS(t.ts - e.ts) <= 5))`;

async function debtPair(c: Ctx, by: "e.id" | "t.id", id: number): Promise<{ expense_id: number; transfer_id: number } | null> {
  return c.env.DB.prepare(
    `SELECT e.id AS expense_id, t.id AS transfer_id
     FROM expenses e JOIN wallet_transfers t ON ${SAME_PAYMENT} JOIN wallets w ON w.id = t.wallet_id
     WHERE ${by} = ? AND e.source = 'pay_debt' AND e.deleted_ms IS NULL AND t.deleted_ms IS NULL AND t.amount > 0
     ORDER BY t.transfer_group DESC, (w.name = e.merchant) DESC, t.id LIMIT 1`,
  ).bind(id).first();
}

/** The repayment expense a transfer belongs to, if any. */
export const repaymentOf = async (c: Ctx, transferId: number) => (await debtPair(c, "t.id", transferId))?.expense_id ?? null;

/** Preset categories plus any names already stored on expenses. */
export async function listCategoryNames(c: Ctx): Promise<string[]> {
  const { results } = await c.env.DB.prepare(
    `SELECT DISTINCT category AS c FROM expenses WHERE deleted_ms IS NULL AND TRIM(category) != ''`,
  ).all<{ c: string }>();
  const preset = new Set(EXPENSE_CATEGORIES.map((x) => x.toLowerCase()));
  const extra = results
    .map((r) => r.c.trim())
    .filter((name) => name && !preset.has(name.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "vi"));
  return [...EXPENSE_CATEGORIES, ...extra];
}

export async function getExpense(c: Ctx, idOrCode: number | string): Promise<ExpenseRow | null> {
  const byCode = typeof idOrCode === "string" && !/^\d+$/.test(idOrCode);
  return c.env.DB.prepare(
    `SELECT e.*, w.name AS wallet_name FROM expenses e JOIN wallets w ON w.id = e.wallet_id
     WHERE e.deleted_ms IS NULL AND ${byCode ? "e.code = ?" : "e.id = ?"}`,
  )
    .bind(byCode ? idOrCode : Number(idOrCode))
    .first<ExpenseRow>();
}

export async function listExpenses(
  c: Ctx,
  opts?: { month?: string; date?: string; category?: string; limit?: number },
): Promise<ExpenseRow[]> {
  const where = ["e.deleted_ms IS NULL"];
  const binds: unknown[] = [];
  if (opts?.date) {
    where.push("e.date = ?");
    binds.push(opts.date);
  } else if (opts?.month) {
    where.push("substr(e.date, 1, 7) = ?");
    binds.push(opts.month);
  }
  if (opts?.category) {
    where.push("e.category = ?");
    binds.push(opts.category);
  }
  binds.push(Math.min(2000, opts?.limit ?? 100));
  const { results } = await c.env.DB.prepare(
    `SELECT e.*, w.name AS wallet_name FROM expenses e JOIN wallets w ON w.id = e.wallet_id
     WHERE ${where.join(" AND ")} ORDER BY e.date DESC, e.id DESC LIMIT ?`,
  )
    .bind(...binds)
    .all<ExpenseRow>();
  return results;
}

export async function updateExpense(
  c: Ctx,
  idOrCode: number | string,
  patch: Partial<{
    date: string;
    time: string;
    category: string;
    description: string;
    qty: number;
    unit: string;
    amount: number;
    wallet_id: number;
    merchant: string;
    note: string;
  }>,
): Promise<ExpenseRow | null> {
  const cur = await getExpense(c, idOrCode);
  if (!cur) return null;
  const qty = patch.qty && patch.qty > 0 ? patch.qty : cur.qty;
  const amount = patch.amount !== undefined ? Math.round(Math.abs(patch.amount)) : cur.amount;
  const unitPrice = Math.round(amount / qty);
  const category = patch.category ? normalizeCategory(patch.category) : cur.category;
  const pair = cur.source === "pay_debt" ? await debtPair(c, "e.id", cur.id) : null;
  if (cur.source === "pay_debt" && patch.wallet_id && patch.wallet_id !== cur.wallet_id) {
    const w = await c.env.DB.prepare("SELECT is_debt FROM wallets WHERE id=?").bind(patch.wallet_id).first<{ is_debt: number }>();
    if (!w || w.is_debt) throw new Error("Khoản trả nợ phải lấy từ ví thường (không phải ví trả sau)");
  }

  const stmts = [c.env.DB.prepare(
    `UPDATE expenses SET date=?, time=?, category=?, description=?, qty=?, unit=?, unit_price=?, amount=?, wallet_id=?, merchant=?, note=?
     WHERE id=?`,
  )
    .bind(
      patch.date ?? cur.date,
      patch.time ?? cur.time,
      category,
      (patch.description ?? cur.description).trim(),
      qty,
      (patch.unit ?? cur.unit).trim(),
      unitPrice,
      amount,
      patch.wallet_id ?? cur.wallet_id,
      (patch.merchant ?? cur.merchant).trim(),
      (patch.note ?? cur.note).trim(),
      cur.id,
    )];
  // The debt side follows, and gets the explicit link if it was an older row.
  if (pair) {
    stmts.push(c.env.DB.prepare("UPDATE wallet_transfers SET amount=?, date=?, transfer_group=? WHERE id=?")
      .bind(amount, patch.date ?? cur.date, debtGroup(cur.code), pair.transfer_id));
  }
  await c.env.DB.batch(stmts);

  const updated = await getExpense(c, cur.id);
  if (updated) {
    const idx = indexExpense(c, updated).catch((e) => console.error("indexExpense", e));
    if (c.bg) c.bg(idx); else await idx;
  }
  return updated;
}

/** Undo a delete. A repayment gets its debt side back too: both were deleted at the same moment. */
export async function restoreExpense(c: Ctx, id: number): Promise<boolean> {
  const row = await c.env.DB.prepare("SELECT amount, source, deleted_ms FROM expenses WHERE id=? AND deleted_ms IS NOT NULL")
    .bind(id).first<{ amount: number; source: string; deleted_ms: number }>();
  if (!row) return false;
  const stmts = [c.env.DB.prepare("UPDATE expenses SET deleted_ms=NULL WHERE id=?").bind(id)];
  if (row.source === "pay_debt") {
    stmts.push(c.env.DB.prepare(
      "UPDATE wallet_transfers SET deleted_ms=NULL WHERE id=(SELECT id FROM wallet_transfers WHERE deleted_ms=? AND amount=? LIMIT 1)",
    ).bind(row.deleted_ms, row.amount));
  }
  await c.env.DB.batch(stmts);
  const back = await getExpense(c, id);
  if (back) {
    const idx = indexExpense(c, back).catch((e) => console.error("indexExpense", e));
    if (c.bg) c.bg(idx); else await idx;
  }
  return true;
}

export async function deleteExpense(c: Ctx, idOrCode: number | string): Promise<boolean> {
  const cur = await getExpense(c, idOrCode);
  if (!cur) return false;
  const pair = cur.source === "pay_debt" ? await debtPair(c, "e.id", cur.id) : null;
  const ms = Date.now();
  const stmts = [c.env.DB.prepare("UPDATE expenses SET deleted_ms=? WHERE id=?").bind(ms, cur.id)];
  // Undoing a repayment also puts the debt back.
  if (pair) stmts.push(c.env.DB.prepare("UPDATE wallet_transfers SET deleted_ms=? WHERE id=?").bind(ms, pair.transfer_id));
  await c.env.DB.batch(stmts);
  await dropExpenseIndex(c, cur.id).catch(() => {});
  return true;
}
