import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";
import { DonutChart } from "../life/Charts";
import { CAT_COLORS, curMonth, DashboardData, Expense, vnd } from "../life/types";
import { LoadError, toast } from "../toast";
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
      .then((d) => { setData(d); setErr(""); })
      .catch((e) => setErr((e as Error).message));
  };

  useEffect(() => { load(); }, [refreshKey]);

  const remove = async (e: Expense) => {
    try {
      await api(`/api/life/expenses/${e.id}`, { method: "DELETE" });
      load();
      toast(`Đã xóa ${e.description} (${vnd(e.amount)})`, async () => { await api(`/api/life/expenses/${e.id}/restore`, { method: "POST" }); load(); });
    } catch (x) {
      toast("Chưa xóa được: " + (x as Error).message);
    }
  };

  if (err && !data) return <LoadError text={err} onRetry={load} />;
  if (!data) return <div class="muted" style="padding:24px;text-align:center">Đang tải chi tiêu…</div>;

  const cats = data.summary.categories
    .filter((c) => c.this_month > 0)
    .sort((a, b) => b.this_month - a.this_month)
    .slice(0, 6);
  const donut = {
    labels: cats.map((c) => c.category),
    values: cats.map((c) => c.this_month),
    colors: cats.map((c) => CAT_COLORS[c.category] || "#5B3E82"),
  };

  return (
    <div class="bento">
      {err && <LoadError text={err} onRetry={load} />}
      <div class="page-head" style="margin-bottom:2px">
        <h2>Chi tiêu</h2>
        <button type="button" onClick={onGoWallets}><Icon name="wallet" size={14} /> Ví</button>
        <button type="button" onClick={onGoStats}><Icon name="board" size={14} /> Thống kê</button>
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
      <div class="bento-cell" style="padding:10px 12px">
        <h3 style="padding:0 4px">Lịch sử gần đây</h3>
        {data.expenses.slice(0, 40).map((e) => (
          <SwipeItem key={e.id} onDelete={() => remove(e)}>
            <div class="row" style="padding:8px 8px;gap:8px">
              <div class="grow" style="min-width:0">
                <div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{e.description}</div>
                <div class="muted" style="font-size:11.5px">{e.date} · {e.category} · {e.wallet_name}</div>
              </div>
              <b style="flex:none;font-size:13px;font-variant-numeric:tabular-nums">{vnd(e.amount)}</b>
            </div>
          </SwipeItem>
        ))}
        {data.expenses.length === 0 && <div class="empty">Chưa có giao dịch</div>}
      </div>
    </div>
  );
}
