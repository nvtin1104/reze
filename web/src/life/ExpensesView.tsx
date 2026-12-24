import { useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";
import { toast } from "../toast";
import { CAT_COLORS, DashboardData, Expense, vnd } from "./types";

export function ExpensesView({
  data,
  onEdit,
  onRefresh,
  onExport,
}: {
  data: DashboardData;
  onEdit: (e: Expense) => void;
  onRefresh: () => void;
  onExport: () => void;
}) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [walletId, setWalletId] = useState("");

  const filtered = useMemo(() => {
    const low = q.trim().toLowerCase();
    return data.expenses.filter((e) => {
      if (cat && e.category !== cat) return false;
      if (walletId && String(e.wallet_id) !== walletId) return false;
      if (low && !`${e.code} ${e.description} ${e.merchant} ${e.note} ${e.category}`.toLowerCase().includes(low)) return false;
      return true;
    });
  }, [data.expenses, q, cat, walletId]);

  const totalFiltered = filtered.reduce((s, e) => s + e.amount, 0);

  const remove = async (e: Expense) => {
    if (e.source === "pay_debt" && !confirm(`Xóa khoản ${e.code} (${e.description} - ${vnd(e.amount)})? Ví trả sau sẽ ghi nợ lại số tiền này.`)) return;
    try { await api(`/api/life/expenses/${e.id}`, { method: "DELETE" }); }
    catch (x) { toast("Chưa xóa được: " + (x as Error).message); return; }
    onRefresh();
    toast(`Đã xóa ${e.code} (${vnd(e.amount)})`, async () => { await api(`/api/life/expenses/${e.id}/restore`, { method: "POST" }); onRefresh(); });
  };

  return (
    <div class="space-y-3">
      <div class="life-card flex flex-wrap items-center gap-2 p-3">
        <div class="min-w-[200px] flex-1">
          <input placeholder="Tìm theo mô tả, nơi mua, mã CT, ghi chú..." value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        </div>
        <select style="width:auto;min-width:145px" value={cat} onChange={(e) => setCat((e.target as HTMLSelectElement).value)}>
          <option value="">Tất cả danh mục</option>
          {data.meta.categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select style="width:auto;min-width:145px" value={walletId} onChange={(e) => setWalletId((e.target as HTMLSelectElement).value)}>
          <option value="">Tất cả ví</option>
          {data.summary.wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <button type="button" style="padding:6px 10px;font-size:12.5px" onClick={onExport}>
          <Icon name="download" size={14} /> Xuất CSV
        </button>
      </div>

      <div class="life-card overflow-hidden">
        <div class="flex items-center justify-between border-b border-dashed border-[var(--line)] px-4 py-2 text-xs">
          <span class="muted">Hiển thị <b style="color:var(--fg)">{filtered.length}</b> / {data.expenses.length} khoản</span>
          <span class="muted">Tổng cộng: <b class="ok text-sm">{vnd(totalFiltered)}</b></span>
        </div>

        {!filtered.length ? (
          <div class="muted py-12 text-center">Không có khoản chi nào khớp bộ lọc.</div>
        ) : (
          <div class="overflow-x-auto">
            <table class="life-table">
              <thead>
                <tr>
                  <th>Ngày / Mã</th>
                  <th>Mô tả & Chi tiết</th>
                  <th>Danh mục</th>
                  <th>SL</th>
                  <th>Ví</th>
                  <th class="text-right">Thành tiền</th>
                  <th class="text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id}>
                    <td class="whitespace-nowrap align-top">
                      <div class="font-bold">{e.date}</div>
                      <div class="muted text-xs">{e.code}{e.time ? ` · ${e.time}` : ""}</div>
                    </td>
                    <td class="align-top">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="font-bold">{e.description}</span>
                        {e.source === "pay_debt" && <span class="tag warn">Trả nợ</span>}
                      </div>
                      {(e.merchant || e.note || e.receipt_code) && (
                        <div class="muted mt-0.5 text-xs">
                          {[e.merchant, e.receipt_code, e.note].filter(Boolean).join(" · ")}
                        </div>
                      )}
                    </td>
                    <td class="whitespace-nowrap align-top">
                      <span class="tag">
                        <span class="h-2 w-2 rounded-full" style={`background:${CAT_COLORS[e.category] || "#64748b"}`} />
                        {e.category}
                      </span>
                    </td>
                    <td class="whitespace-nowrap align-top text-xs">
                      {e.qty} {e.unit}
                      {e.qty !== 1 && <div class="muted text-[11px]">{vnd(e.unit_price)}/{e.unit}</div>}
                    </td>
                    <td class="whitespace-nowrap align-top text-xs font-bold">{e.wallet_name}</td>
                    <td class="whitespace-nowrap text-right align-top font-extrabold">{vnd(e.amount)}</td>
                    <td class="whitespace-nowrap text-right align-top">
                      <div class="inline-flex items-center gap-1">
                        <button type="button" class="icon ghost" title="Chỉnh sửa" onClick={() => onEdit(e)}><Icon name="edit" size={15} /></button>
                        <button type="button" class="icon ghost danger" title="Xóa" onClick={() => remove(e)}><Icon name="trash" size={15} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
