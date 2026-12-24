import { useRef, useState } from "preact/hooks";
import { parseAmount } from "../amount";
import { api } from "../api";
import { Icon } from "../Icon";
import { toast } from "../toast";
import { Recurring } from "./Recurring";
import { DashboardData, todayDate, vnd, Wallet } from "./types";

export function WalletsView({
  data,
  onRefresh,
  onExportTransfers,
}: {
  data: DashboardData;
  onRefresh: () => void;
  onExportTransfers: () => void;
}) {
  const { wallets } = data.summary;
  // The default wallet comes first: it is what the forms start with.
  const normalWallets = wallets.filter((w) => !w.is_debt)
    .sort((a, b) => Number(b.id === data.meta.default_wallet_id) - Number(a.id === data.meta.default_wallet_id));
  const debtWallets = wallets.filter((w) => w.is_debt);

  const [tr, setTr] = useState({
    mode: "transfer" as "transfer" | "income" | "withdraw" | "pay_debt",
    from_wallet_id: String(normalWallets[0]?.id || wallets[0]?.id || ""),
    to_wallet_id: String(normalWallets[1]?.id || wallets[0]?.id || ""),
    amount: "",
    date: todayDate(),
    note: "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [walletErr, setWalletErr] = useState("");

  // Add / Edit wallet form state
  const [wf, setWf] = useState<{
    open: boolean;
    editingId: number | null;
    name: string;
    is_debt: boolean;
    initial_balance: string;
  }>({
    open: false,
    editingId: null,
    name: "",
    is_debt: false,
    initial_balance: "0",
  });
  const [walletBusy, setWalletBusy] = useState(false);
  const transferFormRef = useRef<HTMLFormElement>(null);

  const netTotals = wallets.reduce(
    (acc, w) => ({
      spent: acc.spent + w.total_spent,
      in: acc.in + w.total_in,
      out: acc.out + w.total_out,
      netBal: acc.netBal + (w.is_debt ? 0 : w.current_balance),
      debtBal: acc.debtBal + (w.is_debt ? w.current_balance : 0),
    }),
    { spent: 0, in: 0, out: 0, netBal: 0, debtBal: 0 },
  );

  const openAddWallet = () => {
    setWalletErr("");
    setWf({ open: true, editingId: null, name: "", is_debt: false, initial_balance: "0" });
  };

  const openEditWallet = (w: Wallet) => {
    setWalletErr("");
    setWf({
      open: true,
      editingId: w.id,
      name: w.name,
      is_debt: w.is_debt === 1,
      initial_balance: String(w.initial_balance),
    });
  };

  const saveWallet = async (ev: Event) => {
    ev.preventDefault();
    const name = wf.name.trim();
    if (!name) {
      setWalletErr("Vui lòng nhập tên ví.");
      return;
    }
    const initVal = parseAmount(wf.initial_balance.trim() || "0");
    if (!Number.isFinite(initVal)) { setWalletErr("Số dư đầu không hợp lệ. Gõ kiểu 500k hoặc 500.000."); return; }
    setWalletBusy(true);
    setWalletErr("");
    try {
      if (wf.editingId) {
        await api(`/api/life/wallets/${wf.editingId}`, {
          method: "PUT",
          json: { name, is_debt: wf.is_debt ? 1 : 0, initial_balance: initVal },
        });
      } else {
        await api("/api/life/wallets", {
          method: "POST",
          json: { name, is_debt: wf.is_debt ? 1 : 0, initial_balance: initVal },
        });
      }
      setWf((x) => ({ ...x, open: false, editingId: null }));
      onRefresh();
    } catch (e) {
      setWalletErr((e as Error).message);
    } finally {
      setWalletBusy(false);
    }
  };

  const removeWallet = async (w: Wallet) => {
    if (!confirm(`Xóa ví "${w.name}"? (Chỉ xóa được khi ví chưa có giao dịch hoạt động)`)) return;
    setWalletErr("");
    try {
      await api(`/api/life/wallets/${w.id}`, { method: "DELETE" });
      onRefresh();
    } catch (e) {
      setWalletErr((e as Error).message);
    }
  };

  const reconcile = async (w: Wallet) => {
    const raw = prompt(`Đối soát "${w.name}" - nhập số dư THỰC TẾ hiện tại (VND):`, String(w.current_balance));
    if (raw === null) return;
    const val = parseAmount(raw);
    if (!Number.isFinite(val)) { toast("Số dư không hợp lệ. Gõ kiểu 500k hoặc 500.000."); return; }
    try { await api(`/api/life/wallets/${w.id}`, { method: "PUT", json: { actual_balance: val } }); }
    catch (e) { toast("Chưa đối soát được: " + (e as Error).message); return; }
    onRefresh();
  };

  const prefillPayDebt = (debtWallet: Wallet) => {
    const source = normalWallets[0] || wallets.find((w) => w.id !== debtWallet.id && !w.is_debt);
    setTr({
      mode: "pay_debt",
      from_wallet_id: String(source?.id || ""),
      to_wallet_id: String(debtWallet.id),
      amount: String(Math.abs(debtWallet.current_balance)),
      date: todayDate(),
      note: `Trả nợ ${debtWallet.name}`,
    });
    transferFormRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const setTransferMode = (mode: typeof tr.mode) => {
    if (mode === "pay_debt") {
      const debt = debtWallets[0];
      setTr((x) => ({
        ...x,
        mode,
        from_wallet_id: String(normalWallets[0]?.id || x.from_wallet_id),
        to_wallet_id: String(debt?.id || x.to_wallet_id),
      }));
      return;
    }
    setTr((x) => ({ ...x, mode }));
  };

  const submitTransfer = async (ev: Event) => {
    ev.preventDefault();
    const amt = parseAmount(tr.amount) || 0;
    if (amt <= 0) { setErr("Nhập số tiền lớn hơn 0."); return; }
    if (tr.mode === "pay_debt") {
      if (!tr.from_wallet_id || !tr.to_wallet_id) {
        setErr("Chọn ví nguồn và ví trả sau.");
        return;
      }
      if (!debtWallets.length) {
        setErr("Chưa có ví trả sau. Thêm ví loại Ghi nợ trước.");
        return;
      }
    }
    setBusy(true);
    setErr("");
    try {
      if (tr.mode === "pay_debt") {
        await api("/api/life/pay-debt", {
          method: "POST",
          json: {
            date: tr.date,
            from_wallet_id: Number(tr.from_wallet_id),
            to_wallet_id: Number(tr.to_wallet_id),
            amount: amt,
            note: tr.note.trim(),
          },
        });
      } else {
        await api("/api/life/transfers", {
          method: "POST",
          json: {
            date: tr.date,
            from_wallet_id: tr.mode === "income" ? null : Number(tr.from_wallet_id),
            to_wallet_id: tr.mode === "withdraw" ? null : Number(tr.to_wallet_id),
            amount: amt,
            note: tr.note.trim(),
          },
        });
      }
      setTr((x) => ({ ...x, amount: "", note: "" }));
      onRefresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeTransfer = async (id: number) => {
    if (!confirm("Xóa giao dịch nạp/rút này? (Lệnh chuyển 2 ví sẽ xóa cả cặp; lệnh trả nợ sẽ xóa luôn khoản chi trả nợ)")) return;
    try { await api(`/api/life/transfers/${id}`, { method: "DELETE" }); }
    catch (e) { toast("Chưa xóa được: " + (e as Error).message); return; }
    onRefresh();
    toast("Đã xóa giao dịch ví", async () => { await api(`/api/life/transfers/${id}/restore`, { method: "POST" }); onRefresh(); });
  };

  return (
    <div class="space-y-3.5">
      <div class="life-card overflow-hidden">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[var(--line)] px-4 py-2.5">
          <div>
            <h3 class="m-0 text-sm">Bảng số dư các ví</h3>
            {debtWallets.length > 0 && (
              <div class="muted text-[11px]">
                Ví trả sau hiển thị số âm khi đang nợ và không tính vào Tổng ròng
              </div>
            )}
          </div>
          <button type="button" class="primary" style="padding:5px 10px;font-size:12px" onClick={openAddWallet}>
            <Icon name="plus" size={13} /> Thêm ví
          </button>
        </div>

        {walletErr && <div class="err m-3">{walletErr}</div>}

        {wf.open && (
          <form class="border-b border-dashed border-[var(--line)] bg-[var(--bg)] px-4 py-3" onSubmit={saveWallet}>
            <div class="mb-2 flex items-center justify-between">
              <b class="text-xs">{wf.editingId ? "Chỉnh sửa ví" : "Thêm ví mới"}</b>
              <button type="button" class="icon ghost" onClick={() => setWf((x) => ({ ...x, open: false }))}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <div>
                <label>Tên ví *</label>
                <input
                  autoFocus
                  placeholder="Vd: Vietcombank, SPayLater..."
                  value={wf.name}
                  onInput={(e) => setWf({ ...wf, name: (e.target as HTMLInputElement).value })}
                />
              </div>
              <div>
                <label>Loại ví</label>
                <select
                  value={wf.is_debt ? "1" : "0"}
                  onChange={(e) => setWf({ ...wf, is_debt: (e.target as HTMLSelectElement).value === "1" })}
                >
                  <option value="0">Ví thường (tính vào ròng)</option>
                  <option value="1">Ví trả sau / Ghi nợ (không tính ròng)</option>
                </select>
              </div>
              <div>
                <label>Số dư đầu (VND)</label>
                <input
                  placeholder={wf.is_debt ? "-500000" : "0"}
                  value={wf.initial_balance}
                  onInput={(e) => setWf({ ...wf, initial_balance: (e.target as HTMLInputElement).value })}
                />
              </div>
              <div class="flex items-end gap-1.5">
                <button type="submit" disabled={walletBusy} class="primary flex-1" style="padding:6px 10px;font-size:12.5px">
                  <Icon name="check" size={14} /> {walletBusy ? "Đang lưu..." : "Lưu ví"}
                </button>
                <button
                  type="button"
                  style="padding:6px 10px;font-size:12.5px"
                  onClick={() => setWf((x) => ({ ...x, open: false }))}
                >
                  Hủy
                </button>
              </div>
            </div>
          </form>
        )}

        <div class="overflow-x-auto">
          <table class="life-table">
            <thead>
              <tr>
                <th>Ví</th>
                <th class="text-right">Số dư đầu</th>
                <th class="text-right">Tổng chi</th>
                <th class="text-right">Nạp / Thu</th>
                <th class="text-right">Rút / Chuyển</th>
                <th class="text-right">Số dư hiện tại</th>
                <th class="text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {wallets.map((w) => (
                <tr key={w.id}>
                  <td class="whitespace-nowrap font-bold">
                    {w.name}
                    {w.is_debt === 1 && <span class="tag warn ml-1.5">Trả sau</span>}
                  </td>
                  <td class="muted whitespace-nowrap text-right">{vnd(w.initial_balance)}</td>
                  <td class="muted whitespace-nowrap text-right">{vnd(w.total_spent)}</td>
                  <td class="ok whitespace-nowrap text-right font-bold">{vnd(w.total_in)}</td>
                  <td class="muted whitespace-nowrap text-right">{vnd(w.total_out)}</td>
                  <td class={`whitespace-nowrap text-right font-extrabold ${w.current_balance < 0 ? "bad" : ""}`}>
                    {vnd(w.current_balance)}
                  </td>
                  <td class="whitespace-nowrap text-right">
                    <div class="inline-flex items-center gap-1">
                      {w.is_debt === 1 && w.current_balance < 0 && (
                        <button
                          type="button"
                          class="primary"
                          style="padding:3px 8px;font-size:11.5px"
                          onClick={() => prefillPayDebt(w)}
                        >
                          Trả nợ
                        </button>
                      )}
                      <button type="button" style="padding:3px 8px;font-size:11.5px" onClick={() => reconcile(w)}>
                        Đối soát
                      </button>
                      <button type="button" class="icon ghost" title="Sửa ví" onClick={() => openEditWallet(w)}>
                        <Icon name="edit" size={14} />
                      </button>
                      <button type="button" class="icon ghost danger" title="Xóa ví" onClick={() => removeWallet(w)}>
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              <tr class="life-total">
                <td>Tổng tài khoản ròng</td>
                <td class="muted text-right">-</td>
                <td class="text-right">{vnd(netTotals.spent)}</td>
                <td class="ok text-right">{vnd(netTotals.in)}</td>
                <td class="text-right">{vnd(netTotals.out)}</td>
                <td class={`text-right ${netTotals.netBal < 0 ? "bad" : "ok"}`}>
                  {vnd(netTotals.netBal)}
                  {netTotals.debtBal < 0 && (
                    <div class="bad text-[11px] font-semibold">Nợ trả sau: {vnd(netTotals.debtBal)}</div>
                  )}
                </td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <form ref={transferFormRef} class="life-card p-3.5 sm:p-4" onSubmit={submitTransfer}>
        <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <h3 class="m-0 text-sm">
            {tr.mode === "pay_debt" ? "Trả nợ ví / thẻ trả sau" : "Ghi Nạp / Thu nhập / Chuyển ví"}
          </h3>
          <div class="life-seg">
            {([["transfer", "Chuyển"], ["income", "Thu nhập / Nạp"], ["withdraw", "Rút ra"], ["pay_debt", "Trả nợ"]] as const).map(([k, lbl]) => (
              <button key={k} type="button" class={tr.mode === k ? "on" : ""} onClick={() => setTransferMode(k)}>{lbl}</button>
            ))}
          </div>
        </div>
        {tr.mode === "pay_debt" && (
          <div class="muted mb-2 text-[11px]">
            Trừ tiền ví thường (có log chi tiêu) và giảm nợ ví trả sau. Không tính lại vào ngân sách tháng.
          </div>
        )}
        {err && <div class="err mb-2">{err}</div>}
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {tr.mode !== "income" && (
            <div>
              <label>{tr.mode === "pay_debt" ? "Trả từ ví *" : "Từ ví"}</label>
              <select value={tr.from_wallet_id} onChange={(e) => setTr({ ...tr, from_wallet_id: (e.target as HTMLSelectElement).value })}>
                {(tr.mode === "pay_debt" ? normalWallets : wallets).map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </div>
          )}
          {tr.mode !== "withdraw" && (
            <div>
              <label>{tr.mode === "pay_debt" ? "Ví trả sau *" : "Vào ví"}</label>
              <select value={tr.to_wallet_id} onChange={(e) => setTr({ ...tr, to_wallet_id: (e.target as HTMLSelectElement).value })}>
                {(tr.mode === "pay_debt" ? debtWallets : wallets).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}{w.is_debt ? ` (${vnd(w.current_balance)})` : ""}
                  </option>
                ))}
              </select>
              {tr.mode === "pay_debt" && !debtWallets.length && (
                <div class="err mt-1 text-[11px]">Chưa có ví trả sau — thêm ví loại Ghi nợ ở trên.</div>
              )}
            </div>
          )}
          <div>
            <label>Số tiền (VND)</label>
            <input placeholder="500k hoặc 500.000" value={tr.amount} onInput={(e) => setTr({ ...tr, amount: (e.target as HTMLInputElement).value })} />
          </div>
          <div>
            <label>Ngày</label>
            <input type="date" value={tr.date} onInput={(e) => setTr({ ...tr, date: (e.target as HTMLInputElement).value })} />
          </div>
          <div>
            <label>Ghi chú</label>
            <input
              placeholder={tr.mode === "pay_debt" ? "Vd: trả hết kỳ VTS..." : "Vd: nhận lương, chuyển CK..."}
              value={tr.note}
              onInput={(e) => setTr({ ...tr, note: (e.target as HTMLInputElement).value })}
            />
          </div>
        </div>
        <div class="mt-2.5 flex justify-end">
          <button type="submit" disabled={busy || (tr.mode === "pay_debt" && !debtWallets.length)} class="primary" style="padding:6px 12px;font-size:13px">
            <Icon name="check" size={14} /> {busy ? "Đang ghi..." : tr.mode === "pay_debt" ? "Ghi trả nợ" : "Ghi giao dịch ví"}
          </button>
        </div>
      </form>

      <Recurring data={data} />

      <div class="life-card overflow-hidden">
        <div class="flex items-center justify-between border-b border-dashed border-[var(--line)] px-4 py-2.5">
          <h3 class="m-0 text-sm">Sổ nạp / rút tháng {data.summary.month}</h3>
          <button type="button" style="padding:4px 10px;font-size:12px" onClick={onExportTransfers}>
            <Icon name="download" size={13} /> Xuất CSV
          </button>
        </div>
        {!data.transfers.length ? (
          <div class="muted py-6 text-center text-xs">Chưa có giao dịch nạp/rút nào trong tháng này.</div>
        ) : (
          <div class="divide-y divide-dashed divide-[var(--line)]">
            {data.transfers.map((t) => (
              <div key={t.id} class="flex items-center justify-between gap-2 px-4 py-2">
                <div>
                  <div class="text-xs font-bold">{t.wallet_name}</div>
                  <div class="muted text-[11px]">{t.date}{t.note ? ` · ${t.note}` : ""}</div>
                </div>
                <div class="flex items-center gap-2">
                  <span class={`text-xs font-extrabold ${t.amount > 0 ? "ok" : "bad"}`}>
                    {t.amount > 0 ? `+${vnd(t.amount)}` : vnd(t.amount)}
                  </span>
                  <button type="button" class="icon ghost danger" title="Xóa" onClick={() => removeTransfer(t.id)}>
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
