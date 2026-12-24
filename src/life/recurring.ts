import { Ctx, ownerId } from "../config";
import { sendTgText } from "../telegram";
import { InputError } from "../utils";
import { createExpenses } from "./expenses";
import { fmtVnd, localNowParts, normalizeCategory } from "./types";
import { getWalletById } from "./wallets";

export type Recurring = {
  id: number; description: string; category: string; amount: number;
  wallet_id: number; wallet_name?: string; day: number; active: number; start_month: string;
};

export async function listRecurring(c: Ctx): Promise<Recurring[]> {
  const { results } = await c.env.DB.prepare(
    "SELECT r.*, w.name AS wallet_name FROM recurring_expenses r JOIN wallets w ON w.id=r.wallet_id ORDER BY r.day, r.id",
  ).all<Recurring>();
  return results;
}

const nextMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
};
/** Day 31 falls on the last day of shorter months. */
const dueDate = (ym: string, day: number) => {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, "0")}`;
};

export async function addRecurring(
  c: Ctx,
  b: { description?: string; category?: string; amount?: number; wallet_id?: number; day?: number },
): Promise<void> {
  const description = (b.description ?? "").trim().slice(0, 200);
  const amount = Math.round(Number(b.amount));
  const day = Number(b.day);
  if (!description) throw new InputError("Thiếu mô tả");
  if (!(amount >= 1 && amount < 1e12)) throw new InputError("Số tiền không hợp lệ");
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new InputError("Ngày trong tháng phải từ 1 đến 31");
  if (!(await getWalletById(c, Number(b.wallet_id) || 0))) throw new InputError("Không tìm thấy ví");
  const loc = localNowParts(c);
  // A day that has already passed starts next month: this month's payment is most likely in the ledger already.
  const start = dueDate(loc.month, day) < loc.date ? nextMonth(loc.month) : loc.month;
  await c.env.DB.prepare(
    "INSERT INTO recurring_expenses(description,category,amount,wallet_id,day,start_month) VALUES(?,?,?,?,?,?)",
  ).bind(description, normalizeCategory(b.category), amount, Number(b.wallet_id), day, start).run();
}

export async function setRecurringActive(c: Ctx, id: number, active: boolean): Promise<boolean> {
  const r = await c.env.DB.prepare("UPDATE recurring_expenses SET active=? WHERE id=?").bind(active ? 1 : 0, id).run();
  return Boolean(r.meta.changes);
}

export async function deleteRecurring(c: Ctx, id: number): Promise<boolean> {
  const [r] = await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM recurring_expenses WHERE id=?").bind(id),
    c.env.DB.prepare("DELETE FROM recurring_runs WHERE recurring_id=?").bind(id),
  ]);
  return Boolean(r.meta.changes);
}

/** Cron: book this month's payments whose day has come, once each. */
export async function runRecurring(c: Ctx): Promise<void> {
  const loc = localNowParts(c);
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM recurring_expenses r WHERE active=1 AND start_month<=?1
     AND NOT EXISTS (SELECT 1 FROM recurring_runs x WHERE x.recurring_id=r.id AND x.month=?1)`,
  ).bind(loc.month).all<Recurring>();
  for (const r of results) {
    const date = dueDate(loc.month, r.day);
    if (date > loc.date) continue;
    try {
      const [e] = await createExpenses(c, [{
        date, category: r.category, description: r.description, amount: r.amount, wallet_id: r.wallet_id, source: "recurring",
      }], () => [c.env.DB.prepare("INSERT INTO recurring_runs(recurring_id,month) VALUES(?,?)").bind(r.id, loc.month)]);
      await sendTgText(c, ownerId(c), `Em tự ghi khoản cố định tháng này: ${r.description} ${fmtVnd(r.amount)} (${e?.wallet_name ?? ""}).`, "system")
        .catch((x) => console.error("recurring notice", x));
    } catch (x) {
      console.error("recurring", r.id, x); // another cron run booked it, or it is tried again next minute
    }
  }
}
