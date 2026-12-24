import { Ctx, getS, setS } from "../config";
import { EXPENSE_CATEGORIES, fmtVnd, localNowParts, normalizeCategory, prevMonth, WalletBalance } from "./types";
import { listWalletBalances } from "./wallets";

export type CategoryStat = {
  category: string;
  this_month: number;
  prev_month: number;
  diff: number;
  pct: number;
  tx_count: number;
  /** Monthly limit, 0 = none. */
  budget: number;
};

export type DailyPoint = { date: string; amount: number };
export type MonthlyPoint = { month: string; amount: number };

export type LifeSummary = {
  month: string;
  prev_month: string;
  monthly_budget: number;
  low_balance_warning: number;
  today_spent: number;
  month_spent: number;
  prev_month_spent: number;
  avg_per_day: number;
  month_tx_count: number;
  categories: CategoryStat[];
  daily: DailyPoint[];
  monthly_trend: MonthlyPoint[];
  wallets: WalletBalance[];
};

export function categoryBudgets(c: Ctx): Record<string, number> {
  try {
    const o = JSON.parse(getS(c, "life_category_budgets") || "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));
  } catch {
    return {};
  }
}

/** Set a category's monthly limit; 0 removes it. */
export async function setCategoryBudget(c: Ctx, category: string, amount: number): Promise<void> {
  const all = categoryBudgets(c);
  const name = normalizeCategory(category);
  if (amount > 0) all[name] = Math.round(amount); else delete all[name];
  await setS(c, "life_category_budgets", JSON.stringify(all));
}

/** A sentence to add after booking when this month's limit for the category is nearly used or passed; "" otherwise. */
export async function budgetWarning(c: Ctx, e: { category: string; date: string }): Promise<string> {
  const limit = categoryBudgets(c)[e.category];
  if (!limit || e.date.slice(0, 7) !== localNowParts(c).month) return "";
  const r = await c.env.DB.prepare(
    "SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE deleted_ms IS NULL AND IFNULL(source,'')!='pay_debt' AND category=? AND substr(date,1,7)=?",
  ).bind(e.category, e.date.slice(0, 7)).first<{ s: number }>();
  const spent = r?.s ?? 0;
  if (spent > limit) return ` Tháng này mục ${e.category} đã vượt hạn mức ${fmtVnd(spent - limit)} (${fmtVnd(spent)} trên ${fmtVnd(limit)}).`;
  if (spent >= limit * 0.8) return ` Mục ${e.category} tháng này còn ${fmtVnd(limit - spent)} trong hạn mức ${fmtVnd(limit)}.`;
  return "";
}

export async function getLifeSummary(c: Ctx, monthOpt?: string): Promise<LifeSummary> {
  const loc = localNowParts(c);
  const month = monthOpt && /^\d{4}-\d{2}$/.test(monthOpt) ? monthOpt : loc.month;
  const prev = prevMonth(month);
  const db = c.env.DB;

  // Build 6-month window ending at `month`
  const months6: string[] = [];
  let cur = month;
  for (let i = 0; i < 6; i++) { months6.unshift(cur); cur = prevMonth(cur); }
  const minMonth = months6[0];

  // Exclude pay_debt repayments from spend stats — original BNPL purchases already counted.
  const notPayDebt = "AND IFNULL(source,'') != 'pay_debt'";
  const [todayExp, monthExp, prevExp, catThis, catPrev, dailyRows, trendRows, wallets] = await Promise.all([
    db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND date=?`)
      .bind(loc.date).first<{ s: number }>(),
    db.prepare(`SELECT COALESCE(SUM(amount),0) AS s, COUNT(*) AS n FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)=?`)
      .bind(month).first<{ s: number; n: number }>(),
    db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)=?`)
      .bind(prev).first<{ s: number }>(),
    db.prepare(`SELECT category, SUM(amount) AS s, COUNT(*) AS n FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)=? GROUP BY category`)
      .bind(month).all<{ category: string; s: number; n: number }>(),
    db.prepare(`SELECT category, SUM(amount) AS s FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)=? GROUP BY category`)
      .bind(prev).all<{ category: string; s: number }>(),
    db.prepare(`SELECT date, SUM(amount) AS amount FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)=? GROUP BY date ORDER BY date ASC`)
      .bind(month).all<DailyPoint>(),
    db.prepare(`SELECT substr(date,1,7) AS month, SUM(amount) AS amount FROM expenses WHERE deleted_ms IS NULL ${notPayDebt} AND substr(date,1,7)>=? AND substr(date,1,7)<=? GROUP BY substr(date,1,7) ORDER BY month ASC`)
      .bind(minMonth, month).all<MonthlyPoint>(),
    listWalletBalances(c),
  ]);

  const monthSpent = monthExp?.s ?? 0;
  const prevMonthSpent = prevExp?.s ?? 0;
  const thisMap = new Map(catThis.results.map((r) => [r.category, r]));
  const prevMap = new Map(catPrev.results.map((r) => [r.category, r.s]));

  const budgets = categoryBudgets(c);
  const statFor = (cat: string): CategoryStat => {
    const curRow = thisMap.get(cat);
    const tm = curRow?.s ?? 0;
    const pm = prevMap.get(cat) ?? 0;
    return {
      category: cat,
      this_month: tm,
      prev_month: pm,
      diff: tm - pm,
      pct: monthSpent > 0 ? Math.round((tm / monthSpent) * 1000) / 10 : 0,
      tx_count: curRow?.n ?? 0,
      budget: budgets[cat] ?? 0,
    };
  };
  const known = new Set<string>(EXPENSE_CATEGORIES);
  const categories: CategoryStat[] = EXPENSE_CATEGORIES.map(statFor);
  const extra = [...new Set([...thisMap.keys(), ...prevMap.keys(), ...Object.keys(budgets)])]
    .filter((cat) => cat && !known.has(cat))
    .sort((a, b) => a.localeCompare(b, "vi"));
  for (const cat of extra) {
    const row = statFor(cat);
    if (row.this_month > 0 || row.prev_month > 0 || row.budget > 0) categories.push(row);
  }

  // Average per day: elapsed days for current month, or full days for past months
  const [yy, mm] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const elapsedDays = month === loc.month ? Math.max(1, Number(loc.date.slice(8, 10))) : daysInMonth;
  const avgPerDay = Math.round(monthSpent / elapsedDays);

  const trendMap = new Map(trendRows.results.map((r) => [r.month, r.amount]));
  const monthlyTrend: MonthlyPoint[] = months6.map((m) => ({ month: m, amount: trendMap.get(m) ?? 0 }));

  return {
    month,
    prev_month: prev,
    monthly_budget: Number(getS(c, "life_monthly_budget")) || 0,
    low_balance_warning: Number(getS(c, "life_low_balance_warning")) || 50000,
    today_spent: todayExp?.s ?? 0,
    month_spent: monthSpent,
    prev_month_spent: prevMonthSpent,
    avg_per_day: avgPerDay,
    month_tx_count: monthExp?.n ?? 0,
    categories,
    daily: dailyRows.results,
    monthly_trend: monthlyTrend,
    wallets,
  };
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export expenses or wallet transfers as UTF-8 BOM CSV (opens cleanly in Microsoft Excel). */
export async function exportLifeCsv(c: Ctx, table: "expenses" | "transfers", month?: string): Promise<{ filename: string; csv: string }> {
  const mFilter = month && /^\d{4}-\d{2}$/.test(month) ? month : "";
  const suffix = mFilter || "all";
  const rows: string[][] = [];

  if (table === "expenses") {
    rows.push(["ID", "Ngày", "Giờ", "Danh mục", "Mô tả", "Số lượng", "Đơn vị", "Đơn giá", "Thành tiền", "Ví", "Nơi mua", "Mã hóa đơn", "Nguồn", "Ghi chú"]);
    const sql = mFilter
      ? "SELECT e.*, w.name AS wallet_name FROM expenses e JOIN wallets w ON w.id=e.wallet_id WHERE e.deleted_ms IS NULL AND substr(e.date,1,7)=? ORDER BY e.date ASC, e.id ASC"
      : "SELECT e.*, w.name AS wallet_name FROM expenses e JOIN wallets w ON w.id=e.wallet_id WHERE e.deleted_ms IS NULL ORDER BY e.date ASC, e.id ASC";
    const { results } = await (mFilter ? c.env.DB.prepare(sql).bind(mFilter) : c.env.DB.prepare(sql)).all<any>();
    for (const r of results) {
      rows.push([r.code, r.date, r.time, r.category, r.description, r.qty, r.unit, r.unit_price, r.amount, r.wallet_name, r.merchant, r.receipt_code, r.source, r.note]);
    }
  } else {
    rows.push(["ID", "Ngày", "Ví", "Số tiền", "Nhóm chuyển", "Ghi chú"]);
    const sql = mFilter
      ? "SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id=t.wallet_id WHERE t.deleted_ms IS NULL AND substr(t.date,1,7)=? ORDER BY t.date ASC, t.id ASC"
      : "SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id=t.wallet_id WHERE t.deleted_ms IS NULL ORDER BY t.date ASC, t.id ASC";
    const { results } = await (mFilter ? c.env.DB.prepare(sql).bind(mFilter) : c.env.DB.prepare(sql)).all<any>();
    for (const r of results) {
      rows.push([r.id, r.date, r.wallet_name, r.amount, r.transfer_group, r.note]);
    }
  }

  const csv = "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
  return { filename: `reze-${table}-${suffix}.csv`, csv };
}
