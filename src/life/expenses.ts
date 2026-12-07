import { dropExpenseIndex, indexExpense } from "../ai/rag";
import { Ctx } from "../config";
import { now } from "../utils";
import { EXPENSE_CATEGORIES, ExpenseRow, localNowParts, nextCode, normalizeCategory } from "./types";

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

export async function createExpenses(c: Ctx, items: NewExpenseInput[]): Promise<ExpenseRow[]> {
  if (!items.length) return [];
  const loc = localNowParts(c);
  const firstDate = items[0].date || loc.date;
  const receiptCode = items.length > 1 ? await nextCode(c, "receipt_code", "HD", firstDate) : "";
  const ts = now();
  const created: ExpenseRow[] = [];

  for (const item of items) {
    const date = item.date || loc.date;
    const time = item.time ?? loc.time;
    const category = normalizeCategory(item.category);
    const qty = item.qty && item.qty > 0 ? item.qty : 1;
    const unit = (item.unit || "lần").trim();
    const amount = Math.round(Math.abs(item.amount));
    const unitPrice = Math.round(amount / qty);
    const code = await nextCode(c, "code", "CT", date);

    const r = await c.env.DB.prepare(
      `INSERT INTO expenses(code,date,time,category,description,qty,unit,unit_price,amount,wallet_id,merchant,receipt_code,source,file_id,note,ts)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
      .bind(
        code,
        date,
        time,
        category,
        item.description.trim(),
        qty,
        unit,
        unitPrice,
        amount,
        item.wallet_id,
        (item.merchant ?? "").trim(),
        receiptCode,
        item.source ?? "text",
        item.file_id ?? null,
        (item.note ?? "").trim(),
        ts,
      )
      .run();

    const id = r.meta.last_row_id as number;
    const row = await getExpense(c, id);
    if (row) {
      created.push(row);
      const idx = indexExpense(c, row).catch((e) => console.error("indexExpense", e));
      if (c.bg) c.bg(idx); else await idx;
    }
  }
  return created;
}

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
  binds.push(Math.min(500, opts?.limit ?? 100));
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

  await c.env.DB.prepare(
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
    )
    .run();

  const updated = await getExpense(c, cur.id);
  if (updated) {
    const idx = indexExpense(c, updated).catch((e) => console.error("indexExpense", e));
    if (c.bg) c.bg(idx); else await idx;
  }
  return updated;
}

export async function deleteExpense(c: Ctx, idOrCode: number | string): Promise<boolean> {
  const cur = await getExpense(c, idOrCode);
  if (!cur) return false;
  await c.env.DB.prepare("UPDATE expenses SET deleted_ms=? WHERE id=?").bind(Date.now(), cur.id).run();
  await dropExpenseIndex(c, cur.id).catch(() => {});
  return true;
}
