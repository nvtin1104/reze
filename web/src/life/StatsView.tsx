import { parseAmount } from "../amount";
import { api } from "../api";
import { toast } from "../toast";
import { CompareBarChart } from "./Charts";
import { CAT_COLORS, DashboardData, vnd } from "./types";

export function StatsView({ data, onRefresh }: { data: DashboardData; onRefresh: () => void }) {
  const editLimit = async (category: string, now: number) => {
    const raw = prompt(`Hạn mức mỗi tháng cho "${category}" (vd: 2tr, nhập 0 để bỏ):`, now ? vnd(now) : "");
    if (raw === null || !raw.trim()) return;
    const amount = parseAmount(raw);
    if (!(amount >= 0)) { toast("Số tiền không hợp lệ. Gõ kiểu 2tr hoặc 2.000.000."); return; }
    try { await api("/api/life/budget", { method: "PUT", json: { category, amount } }); onRefresh(); }
    catch (e) { toast("Chưa lưu được: " + (e as Error).message); }
  };
  const { summary: s } = data;
  const visible = s.categories.filter((c) => c.this_month > 0 || c.prev_month > 0);

  return (
    <div class="space-y-3.5">
      <div class="life-card p-3.5 sm:p-4">
        <h3 class="mb-2 text-sm">So sánh theo danh mục: {s.month} vs {s.prev_month}</h3>
        <CompareBarChart
          labels={visible.map((c) => c.category)}
          curValues={visible.map((c) => c.this_month)}
          prevValues={visible.map((c) => c.prev_month)}
          curLabel={`Tháng ${s.month}`}
          prevLabel={`Tháng ${s.prev_month}`}
        />
      </div>

      <div class="life-card overflow-hidden">
        <div class="border-b border-dashed border-[var(--line)] px-4 py-2.5">
          <h3 class="m-0 text-sm">Chi tiết theo danh mục</h3>
        </div>
        <div class="overflow-x-auto">
          <table class="life-table">
            <thead>
              <tr>
                <th>Danh mục</th>
                <th class="text-right">Tháng {s.month}</th>
                <th class="text-right">Hạn mức</th>
                <th class="text-right">% tháng</th>
                <th class="text-right">Tháng {s.prev_month}</th>
                <th class="text-right">Chênh lệch</th>
                <th class="text-right">Số GD</th>
              </tr>
            </thead>
            <tbody>
              {s.categories.map((c) => (
                <tr key={c.category}>
                  <td class="whitespace-nowrap font-bold">
                    <span class="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={`background:${CAT_COLORS[c.category] || "#64748b"}`} />
                    {c.category}
                  </td>
                  <td class="whitespace-nowrap text-right font-extrabold">{vnd(c.this_month)}</td>
                  <td class="whitespace-nowrap text-right">
                    <button type="button" class="ghost" style="padding:2px 6px;font-size:12px" title="Đặt hạn mức tháng" onClick={() => editLimit(c.category, c.budget)}>
                      {c.budget ? <span class={c.this_month > c.budget ? "bad" : ""}>{vnd(c.budget)} · {Math.round((c.this_month / c.budget) * 100)}%</span> : "Đặt"}
                    </button>
                  </td>
                  <td class="muted whitespace-nowrap text-right">{c.pct}%</td>
                  <td class="muted whitespace-nowrap text-right">{vnd(c.prev_month)}</td>
                  <td class={`whitespace-nowrap text-right font-bold ${c.diff > 0 ? "bad" : c.diff < 0 ? "ok" : "muted"}`}>
                    {c.diff > 0 ? `+${vnd(c.diff)}` : c.diff < 0 ? vnd(c.diff) : "0đ"}
                  </td>
                  <td class="muted whitespace-nowrap text-right">{c.tx_count}</td>
                </tr>
              ))}
              <tr class="life-total">
                <td>Tổng cộng</td>
                <td class="text-right">{vnd(s.month_spent)}</td>
                <td />
                <td class="text-right">{s.month_spent > 0 ? "100%" : "0%"}</td>
                <td class="text-right">{vnd(s.prev_month_spent)}</td>
                <td class={`text-right ${s.month_spent - s.prev_month_spent > 0 ? "bad" : "ok"}`}>
                  {s.month_spent - s.prev_month_spent > 0 ? `+${vnd(s.month_spent - s.prev_month_spent)}` : vnd(s.month_spent - s.prev_month_spent)}
                </td>
                <td class="text-right">{s.month_tx_count}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
