export type Wallet = {
  id: number;
  name: string;
  is_debt: number;
  initial_balance: number;
  total_spent: number;
  total_in: number;
  total_out: number;
  current_balance: number;
};

export type Expense = {
  id: number;
  code: string;
  date: string;
  time: string;
  category: string;
  description: string;
  qty: number;
  unit: string;
  unit_price: number;
  amount: number;
  wallet_id: number;
  wallet_name: string;
  merchant: string;
  receipt_code: string;
  source: string;
  note: string;
};

export type Transfer = {
  id: number;
  date: string;
  wallet_id: number;
  wallet_name: string;
  amount: number;
  transfer_group: string;
  note: string;
};

export type CategoryStat = {
  category: string;
  this_month: number;
  prev_month: number;
  diff: number;
  pct: number;
  tx_count: number;
};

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
  daily: { date: string; amount: number }[];
  monthly_trend: { month: string; amount: number }[];
  wallets: Wallet[];
};

export type DashboardData = {
  summary: LifeSummary;
  expenses: Expense[];
  transfers: Transfer[];
  meta: { categories: string[] };
};

/** Reze palette only — plum / bomb / emerald (+ soft mixes) */
export const CAT_COLORS: Record<string, string> = {
  "Ăn uống": "#5D3E5E",
  "Đi chợ": "#7A5A7B",
  "Di chuyển": "#FF4C29",
  "Nhà ở": "#C96B58",
  "Hóa đơn": "#059669",
  "Mua sắm": "#5D3E5E",
  "Sức khỏe": "#FF4C29",
  "Giải trí": "#7A5A7B",
  "Học tập": "#059669",
  "Công việc": "#4A314B",
  "Gia đình & Quà": "#FF4C29",
  "Khác": "#9A8A9B",
};

export function vnd(n: number): string {
  const r = Math.round(n);
  return `${r < 0 ? "-" : ""}${String(Math.abs(r)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}đ`;
}

export function vndShort(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")}tr`;
  if (abs >= 1_000) return `${sign}${Math.round(abs / 1_000)}k`;
  return `${sign}${abs}`;
}

export function curMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function todayDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
