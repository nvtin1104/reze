import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";
import { DonutChart } from "../life/Charts";
import { CAT_COLORS, curMonth, DashboardData, Expense, vnd } from "../life/types";
import { SwipeItem } from "./SwipeItem";

export function SpendPane({
  refreshKey,
  onGoWallets,
  onGoStats,
}: {
  refreshKey: number;
  onGoWallets: () => void;
  onGoStats: () => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [err, setErr] = useState("");

  const load = () => {
    api<DashboardData>(`/api/life/dashboard?month=${curMonth()}`)
      .then(setData)
      .catch((e) => setErr((e as Error).message));
  };

  useEffect(() => { load(); }, [refreshKey]);

  const remove = async (e: Expense) => {
    try {
      await api(`/api/life/expenses/${e.id}`, { method: "DELETE" });
      load();
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  if (err) return <div class="err">{err}</div>;
  if (!data) return <div class="muted" style="padding:24px;text-align:center">Đang tải chi tiêu…</div>;

  const cats = data.summary.categories
    .filter((c) => c.this_month > 0)
    .sort((a, b) => b.this_month - a.this_month)
    .slice(0, 6);
  const donut = {
    labels: cats.map((c) => c.category),
    values: cats.map((c) => c.this_month),
    colors: cats.map((c) => CAT_COLORS[c.category] || "#5D3E5E"),
  };

  return (
    <div class="bento" style="max-width:760px">
      <div class="page-head" style="margin-bottom:4px">
        <h2 style="font-size:22px">Chi tiêu</h2>
        <button type="button" onClick={onGoWallets}><Icon name="wallet" size={15} /> Ví</button>
        <button type="button" onClick={onGoStats}><Icon name="board" size={15} /> Thống kê</button>
      </div>
      <div class="bento-cell">
        <h3>Theo danh mục · {data.summary.month}</h3>
        {cats.length === 0 ? (
          <div class="empty">Chưa có chi tiêu tháng này</div>
        ) : (
          <DonutChart labels={donut.labels} values={donut.values} colors={donut.colors} />
        )}
        <div class="bento-sub" style="margin-top:8px">
          Tổng tháng: <b style="color:var(--fg)">{vnd(data.summary.month_spent)}</b>
        </div>
      </div>
      <div class="bento-cell" style="padding:12px 14px">
        <h3 style="padding:0 6px">Lịch sử gần đây</h3>
        {data.expenses.slice(0, 40).map((e) => (
          <SwipeItem key={e.id} onDelete={() => remove(e)}>
            <div class="row" style="padding:12px 14px;gap:10px">
              <div class="grow" style="min-width:0">
                <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{e.description}</div>
                <div class="muted" style="font-size:12px">{e.date} · {e.category} · {e.wallet_name}</div>
              </div>
              <b style="flex:none">{vnd(e.amount)}</b>
            </div>
          </SwipeItem>
        ))}
        {data.expenses.length === 0 && <div class="empty">Chưa có giao dịch</div>}
      </div>
    </div>
  );
}
