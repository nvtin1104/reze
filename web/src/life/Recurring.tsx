import { useEffect, useState } from "preact/hooks";
import { parseAmount } from "../amount";
import { api } from "../api";
import { Icon } from "../Icon";
import { LoadError, toast } from "../toast";
import { DashboardData, vnd } from "./types";

type Item = { id: number; description: string; category: string; amount: number; wallet_name: string; day: number; active: number };

/** Monthly fixed expenses: the server books each one on its day. */
export function Recurring({ data }: { data: DashboardData }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [open, setOpen] = useState(false);
  const blank = { description: "", amount: "", day: "1", category: "Hóa đơn", wallet_id: String(data.meta.default_wallet_id ?? data.summary.wallets[0]?.id ?? "") };
  const [f, setF] = useState(blank);
  const [err, setErr] = useState("");

  const load = () => api<{ items: Item[] }>("/api/life/recurring")
    .then((r) => { setItems(r.items); setLoadErr(""); }).catch((e) => setLoadErr(e.message));
  useEffect(() => { load(); }, []);

  const act = async (run: () => Promise<unknown>) => {
    try { await run(); await load(); } catch (e) { toast((e as Error).message); }
  };
  const add = async (ev: Event) => {
    ev.preventDefault();
    setErr("");
    try {
      const amount = parseAmount(f.amount);
      if (!f.description.trim() || !(amount > 0)) { setErr("Nhập mô tả và số tiền (vd: 200k)."); return; }
      await api("/api/life/recurring", { method: "POST", json: { ...f, amount, day: Number(f.day), wallet_id: Number(f.wallet_id) } });
      setF(blank);
      setOpen(false);
      await load();
    } catch (e) { setErr((e as Error).message); }
  };
  const set = (k: keyof typeof blank) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });

  return (
    <div class="life-card overflow-hidden">
      <div class="flex items-center justify-between border-b border-dashed border-[var(--line)] px-4 py-2.5">
        <div>
          <h3 class="m-0 text-sm">Khoản chi cố định hằng tháng</h3>
          <div class="muted text-[11px]">Tự ghi vào sổ khi đến ngày và báo qua Telegram</div>
        </div>
        <button type="button" style="padding:4px 10px;font-size:12px" onClick={() => setOpen(!open)}><Icon name={open ? "x" : "plus"} size={13} /> {open ? "Đóng" : "Thêm"}</button>
      </div>
      {loadErr && <div class="p-3"><LoadError text={loadErr} onRetry={load} /></div>}
      {open && (
        <form class="grid grid-cols-1 gap-2.5 border-b border-dashed border-[var(--line)] px-4 py-3 sm:grid-cols-2 lg:grid-cols-6" onSubmit={add}>
          <div class="lg:col-span-2"><label>Mô tả</label><input placeholder="Vd: Tiền nhà, Internet" value={f.description} onInput={set("description")} /></div>
          <div><label>Số tiền</label><input placeholder="200k" value={f.amount} onInput={set("amount")} /></div>
          <div><label>Ngày trong tháng</label><input type="number" min="1" max="31" value={f.day} onInput={set("day")} /></div>
          <div><label>Danh mục</label><select value={f.category} onChange={set("category")}>{data.meta.categories.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
          <div><label>Ví</label><select value={f.wallet_id} onChange={set("wallet_id")}>{data.summary.wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
          {err && <div class="err sm:col-span-2 lg:col-span-6">{err}</div>}
          <div class="sm:col-span-2 lg:col-span-6"><button type="submit" class="primary" style="padding:6px 12px;font-size:13px">Lưu khoản cố định</button></div>
        </form>
      )}
      {items && !items.length && !open && <div class="muted px-4 py-3 text-xs">Chưa có khoản nào.</div>}
      {items?.map((i) => (
        <div key={i.id} class="flex items-center justify-between gap-2 px-4 py-2" style={i.active ? "" : "opacity:.55"}>
          <div class="min-w-0">
            <div class="text-xs font-bold">{i.description}</div>
            <div class="muted text-[11px]">Ngày {i.day} · {i.category} · {i.wallet_name}{i.active ? "" : " · đang tạm dừng"}</div>
          </div>
          <div class="flex items-center gap-2">
            <b class="text-xs">{vnd(i.amount)}</b>
            <button type="button" style="padding:3px 8px;font-size:11.5px" onClick={() => act(() => api(`/api/life/recurring/${i.id}`, { method: "PUT", json: { active: !i.active } }))}>{i.active ? "Tạm dừng" : "Bật lại"}</button>
            <button type="button" class="icon ghost danger" title="Xóa" aria-label="Xóa" onClick={() => { if (confirm(`Xóa khoản cố định "${i.description}"? Các khoản đã ghi vẫn giữ nguyên.`)) act(() => api(`/api/life/recurring/${i.id}`, { method: "DELETE" })); }}><Icon name="trash" size={14} /></button>
          </div>
        </div>
      ))}
    </div>
  );
}
