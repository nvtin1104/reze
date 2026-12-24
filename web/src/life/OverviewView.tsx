import { useState } from "preact/hooks";
import { parseAmount } from "../amount";
import { api } from "../api";
import { Icon } from "../Icon";
import { toast } from "../toast";
import { BarChart, DonutChart } from "./Charts";
import { CAT_COLORS, DashboardData, Expense, vnd } from "./types";

export function OverviewView({
  data,
  onEdit,
  onGoExpenses,
  onRefresh,
}: {
  data: DashboardData;
  onEdit: (e: Expense) => void;
  onGoExpenses: () => void;
  onRefresh: () => void;
}) {
  const { summary: s, expenses } = data;
  const [barMode, setBarMode] = useState<"daily" | "monthly">("daily");

  const netBalance = s.wallets.filter((w) => !w.is_debt).reduce((sum, w) => sum + w.current_balance, 0);
  const debtBalance = s.wallets.filter((w) => w.is_debt && w.current_balance < 0).reduce((sum, w) => sum + w.current_balance, 0);
  const diffPrev = s.month_spent - s.prev_month_spent;
  const diffPct = s.prev_month_spent > 0 ? Math.round((diffPrev / s.prev_month_spent) * 100) : null;
  const budgetPct = s.monthly_budget > 0 ? Math.min(100, Math.round((s.month_spent / s.monthly_budget) * 100)) : 0;
  const budgetOver = s.monthly_budget > 0 && s.month_spent > s.monthly_budget;
  const lowCount = s.wallets.filter((w) => !w.is_debt && w.current_balance < s.low_balance_warning).length;

  const activeCats = s.categories.filter((c) => c.this_month > 0).sort((a, b) => b.this_month - a.this_month);

  const editBudget = async () => {
    const raw = prompt("Nhập ngân sách tháng (VND, nhập 0 để tắt):", String(s.monthly_budget));
    if (raw === null) return;
    const val = parseAmount(raw);
    if (!(val >= 0)) { toast("Số tiền không hợp lệ. Gõ kiểu 5tr hoặc 5.000.000."); return; }
    try { await api("/api/life/budget", { method: "PUT", json: { monthly_budget: val } }); }
    catch (e) { toast("Chưa lưu được: " + (e as Error).message); return; }
    onRefresh();
  };

  return (
    <div class="space-y-3.5">
      {/* 4 KPI cards in Ailan warm stationery palette */}
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="life-card p-3.5" style="background:var(--note-mint)">
          <div class="muted text-[11px] font-bold uppercase tracking-wide">Tổng chi tháng {s.month}</div>
          <div class="mt-1 text-xl font-extrabold">{vnd(s.month_spent)}</div>
          <div class="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span class="muted">{s.month_tx_count} giao dịch</span>
            {diffPct !== null && (
              <span class={`tag ${diffPrev > 0 ? "bad" : "ok"}`}>
                {diffPrev > 0 ? `+${diffPct}%` : `${diffPct}%`} so tháng trước
              </span>
            )}
          </div>
        </div>

        <div class="life-card p-3.5" style="background:var(--note-yellow)">
          <div class="muted text-[11px] font-bold uppercase tracking-wide">Chi hôm nay & TB/ngày</div>
          <div class="mt-1 text-xl font-extrabold">{vnd(s.today_spent)}</div>
          <div class="muted mt-1 text-xs">Trung bình: <b style="color:var(--fg)">{vnd(s.avg_per_day)}</b> / ngày</div>
        </div>

        <div class="life-card p-3.5" style="background:var(--note-sage)">
          <div class="muted text-[11px] font-bold uppercase tracking-wide">Tổng số dư ròng</div>
          <div class={`mt-1 text-xl font-extrabold ${netBalance < 0 ? "bad" : "ok"}`}>{vnd(netBalance)}</div>
          <div class="muted mt-1 text-xs">
            {debtBalance < 0 ? (
              <span>Nợ trả sau: <b class="bad">{vnd(debtBalance)}</b> (không tính ròng)</span>
            ) : lowCount > 0 ? (
              `${lowCount} ví thường dưới ngưỡng cảnh báo`
            ) : (
              "Các ví thường đang ổn định"
            )}
          </div>
        </div>

        <div class="life-card p-3.5" style="background:var(--note-peach)">
          <div class="flex items-center justify-between gap-2">
            <span class="muted text-[11px] font-bold uppercase tracking-wide">Ngân sách tháng</span>
            <button type="button" onClick={editBudget} style="padding:2px 8px;font-size:11.5px">Đặt hạn mức</button>
          </div>
          <div class="mt-1 text-xl font-extrabold">
            {s.monthly_budget > 0 ? vnd(s.monthly_budget) : "Chưa đặt"}
          </div>
          {s.monthly_budget > 0 ? (
            <div class="mt-2">
              <div class="h-2 w-full overflow-hidden rounded-full" style="background:var(--line)">
                <div
                  class="h-full rounded-full"
                  style={`width:${budgetPct}%;background:${budgetOver ? "var(--bad)" : budgetPct > 80 ? "var(--warn)" : "var(--accent)"}`}
                />
              </div>
              <div class="muted mt-1 flex justify-between text-xs">
                <span>Đã dùng {Math.round((s.month_spent / s.monthly_budget) * 100)}%</span>
                <span>{budgetOver ? `Vượt ${vnd(s.month_spent - s.monthly_budget)}` : `Còn ${vnd(s.monthly_budget - s.month_spent)}`}</span>
              </div>
            </div>
          ) : (
            <div class="muted mt-1.5 text-xs">Bấm "Đặt hạn mức" để theo dõi tiến độ chi</div>
          )}
        </div>
      </div>

      {/* Charts */}
      <div class="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div class="life-card p-3.5 sm:p-4 lg:col-span-5">
          <h3 class="mb-2 text-sm">Cơ cấu chi tiêu theo danh mục</h3>
          <DonutChart
            labels={activeCats.map((c) => c.category)}
            values={activeCats.map((c) => c.this_month)}
            colors={activeCats.map((c) => CAT_COLORS[c.category] || "#64748b")}
          />
        </div>

        <div class="life-card p-3.5 sm:p-4 lg:col-span-7">
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 class="m-0 text-sm">{barMode === "daily" ? `Chi tiêu theo ngày (${s.month})` : "Xu hướng 6 tháng gần nhất"}</h3>
            <div class="life-seg">
              <button type="button" class={barMode === "daily" ? "on" : ""} onClick={() => setBarMode("daily")}>Theo ngày</button>
              <button type="button" class={barMode === "monthly" ? "on" : ""} onClick={() => setBarMode("monthly")}>6 tháng</button>
            </div>
          </div>
          {barMode === "daily" ? (
            <BarChart labels={s.daily.map((d) => d.date.slice(8, 10) + "/" + d.date.slice(5, 7))} values={s.daily.map((d) => d.amount)} />
          ) : (
            <BarChart labels={s.monthly_trend.map((m) => m.month.slice(5) + "/" + m.month.slice(2, 4))} values={s.monthly_trend.map((m) => m.amount)} />
          )}
        </div>
      </div>

      {/* Recent transactions */}
      <div class="life-card p-3.5 sm:p-4">
        <div class="mb-2 flex items-center justify-between">
          <h3 class="m-0 text-sm">Giao dịch gần đây</h3>
          <button type="button" class="ghost" style="font-size:12px;color:var(--accent)" onClick={onGoExpenses}>
            Xem tất cả ({expenses.length})
          </button>
        </div>
        {!expenses.length ? (
          <div class="muted py-6 text-center text-xs">Chưa có giao dịch nào trong tháng {s.month}.</div>
        ) : (
          <div class="divide-y divide-dashed divide-[var(--line)]">
            {expenses.slice(0, 8).map((e) => (
              <div
                key={e.id}
                onClick={() => onEdit(e)}
                class="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--accent-soft)]/50"
              >
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="h-2.5 w-2.5 flex-none rounded-full" style={`background:${CAT_COLORS[e.category] || "#64748b"}`} />
                    <span class="truncate text-sm font-bold">{e.description}</span>
                    <span class="tag hidden sm:inline-flex">{e.category}</span>
                  </div>
                  <div class="muted mt-0.5 truncate pl-4.5 text-xs">
                    {e.code} · {e.date}{e.time ? ` ${e.time}` : ""} · {e.wallet_name}{e.merchant ? ` · ${e.merchant}` : ""}
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <span class="text-sm font-extrabold">{vnd(e.amount)}</span>
                  <Icon name="edit" size={14} class="text-[var(--muted)]" />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
