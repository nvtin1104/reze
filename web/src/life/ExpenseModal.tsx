import { useState } from "preact/hooks";
import { parseAmount } from "../amount";
import { api } from "../api";
import { Icon } from "../Icon";
import { Expense, todayDate, vnd, Wallet } from "./types";

export function ExpenseModal({
  initial,
  categories,
  wallets,
  defaultWalletId,
  onClose,
  onSaved,
}: {
  initial: Expense | null;
  categories: string[];
  wallets: Wallet[];
  defaultWalletId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const defaultIncomeWallet = wallets.find((w) => w.id === defaultWalletId) || wallets.find((w) => !w.is_debt) || wallets[0];
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [f, setF] = useState({
    date: initial?.date || todayDate(),
    time: initial?.time || "",
    category: initial?.category || categories[0] || "Ăn uống",
    description: initial?.description || "",
    qty: String(initial?.qty ?? 1),
    unit: initial?.unit || "lần",
    amount: initial ? String(initial.amount) : "",
    wallet_id: String(initial?.wallet_id || defaultWalletId || wallets[0]?.id || ""),
    income_wallet_id: String(defaultIncomeWallet?.id || ""),
    merchant: initial?.merchant || "",
    note: initial?.note || "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const numAmt = parseAmount(f.amount) || 0;
  const numQty = Number(f.qty) || 1;
  const unitPrice = numAmt > 0 && numQty > 0 ? Math.round(numAmt / numQty) : 0;
  const isIncome = !initial && kind === "income";
  const selectedIncomeWallet = wallets.find((w) => String(w.id) === f.income_wallet_id);

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (!f.description.trim() || numAmt <= 0) {
      setErr("Vui lòng nhập mô tả và số tiền hợp lệ.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      if (isIncome) {
        const noteText = [f.description.trim(), f.note.trim()].filter(Boolean).join(" - ");
        await api("/api/life/transfers", {
          method: "POST",
          json: {
            date: f.date,
            from_wallet_id: null,
            to_wallet_id: Number(f.income_wallet_id),
            amount: numAmt,
            note: noteText,
          },
        });
      } else {
        const body = {
          date: f.date,
          time: f.time.trim(),
          category: f.category,
          description: f.description.trim(),
          qty: numQty,
          unit: f.unit.trim() || "lần",
          amount: numAmt,
          wallet_id: Number(f.wallet_id),
          merchant: f.merchant.trim(),
          note: f.note.trim(),
        };
        if (initial) await api(`/api/life/expenses/${initial.id}`, { method: "PUT", json: body });
        else await api("/api/life/expenses", { method: "POST", json: body });
      }
      onSaved();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 backdrop-blur-xs" onClick={onClose}>
      <form class="life-card w-full max-w-lg p-4 sm:p-5" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div class="mb-3 flex items-center justify-between gap-2 border-b border-dashed border-[var(--line)] pb-2.5">
          <div>
            <h3 class="m-0 text-base">
              {initial ? `Chỉnh sửa ${initial.code}` : isIncome ? "Ghi khoản thu mới" : "Ghi khoản chi mới"}
            </h3>
            <div class="muted text-[11px]">
              {isIncome
                ? selectedIncomeWallet?.is_debt
                  ? "Nạp / trả nợ trực tiếp vào ví trả sau"
                  : "Cộng tiền vào số dư ví"
                : unitPrice > 0
                  ? `Đơn giá tạm tính: ${vnd(unitPrice)} / ${f.unit || "lần"}`
                  : "Nhập thông tin khoản chi"}
            </div>
          </div>
          <div class="flex items-center gap-2">
            {!initial && (
              <div class="life-seg">
                <button type="button" class={kind === "expense" ? "on" : ""} onClick={() => { setKind("expense"); setErr(""); }}>
                  Khoản chi
                </button>
                <button type="button" class={kind === "income" ? "on" : ""} onClick={() => { setKind("income"); setErr(""); }}>
                  Khoản thu
                </button>
              </div>
            )}
            <button type="button" class="icon ghost" onClick={onClose}><Icon name="x" size={16} /></button>
          </div>
        </div>

        {err && <div class="err mb-2.5">{err}</div>}

        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label>{isIncome ? "Nguồn thu / Mô tả *" : "Mô tả *"}</label>
            <input
              autoFocus
              placeholder={isIncome ? "Vd: Lương tháng, Thưởng, Hoàn tiền..." : "Vd: Phở bò, Đổ xăng, Claude AI..."}
              value={f.description}
              onInput={(e) => setF({ ...f, description: (e.target as HTMLInputElement).value })}
            />
          </div>

          <div>
            <label>{isIncome ? "Số tiền thu (VND) *" : "Thành tiền (VND) *"}</label>
            <input
              placeholder={isIncome ? "5tr hoặc 5.000.000" : "45k hoặc 45.000"}
              value={f.amount}
              onInput={(e) => setF({ ...f, amount: (e.target as HTMLInputElement).value })}
            />
          </div>

          {isIncome ? (
            <div>
              <label>Vào ví</label>
              <select value={f.income_wallet_id} onChange={(e) => setF({ ...f, income_wallet_id: (e.target as HTMLSelectElement).value })}>
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}{w.is_debt ? " (Trả sau)" : ""}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div>
              <label>Ví thanh toán</label>
              <select value={f.wallet_id} onChange={(e) => setF({ ...f, wallet_id: (e.target as HTMLSelectElement).value })}>
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}{w.is_debt ? " (Trả sau)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!isIncome && (
            <div>
              <label>Danh mục</label>
              <select value={f.category} onChange={(e) => setF({ ...f, category: (e.target as HTMLSelectElement).value })}>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          )}

          <div class={isIncome ? "" : "grid grid-cols-2 gap-2"}>
            <div>
              <label>Ngày</label>
              <input type="date" value={f.date} onInput={(e) => setF({ ...f, date: (e.target as HTMLInputElement).value })} />
            </div>
            {!isIncome && (
              <div>
                <label>Giờ</label>
                <input type="time" value={f.time} onInput={(e) => setF({ ...f, time: (e.target as HTMLInputElement).value })} />
              </div>
            )}
          </div>

          {!isIncome && (
            <>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label>Số lượng</label>
                  <input type="number" step="any" min="0.01" value={f.qty} onInput={(e) => setF({ ...f, qty: (e.target as HTMLInputElement).value })} />
                </div>
                <div>
                  <label>Đơn vị</label>
                  <input placeholder="lần, phần, kg..." value={f.unit} onInput={(e) => setF({ ...f, unit: (e.target as HTMLInputElement).value })} />
                </div>
              </div>

              <div>
                <label>Nơi mua</label>
                <input placeholder="Cửa hàng, app, quán..." value={f.merchant} onInput={(e) => setF({ ...f, merchant: (e.target as HTMLInputElement).value })} />
              </div>
            </>
          )}

          <div class="sm:col-span-2">
            <label>Ghi chú</label>
            <input placeholder="Ghi chú thêm (tùy chọn)" value={f.note} onInput={(e) => setF({ ...f, note: (e.target as HTMLInputElement).value })} />
          </div>
        </div>

        <div class="mt-3.5 flex items-center justify-end gap-2">
          <button type="button" style="padding:6px 12px;font-size:13px" onClick={onClose}>Hủy</button>
          <button type="submit" disabled={busy} class="primary" style="padding:6px 14px;font-size:13px">
            <Icon name="check" size={15} /> {busy ? "Đang lưu..." : initial ? "Cập nhật" : isIncome ? "Lưu khoản thu" : "Lưu khoản chi"}
          </button>
        </div>
      </form>
    </div>
  );
}
