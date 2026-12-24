import { useState } from "preact/hooks";
import { parseAmount } from "../amount";
import { api } from "../api";
import { BottomSheet } from "./BottomSheet";

const CAT_SHORT: Record<string, string> = {
  "Ăn uống": "Ăn",
  "Đi chợ": "Chợ",
  "Di chuyển": "Xe",
  "Nhà ở": "Nhà",
  "Hóa đơn": "Bill",
  "Mua sắm": "Mua",
  "Sức khỏe": "SK",
  "Giải trí": "Vui",
  "Học tập": "Học",
  "Công việc": "Job",
  "Gia đình & Quà": "GD",
  "Khác": "…",
};

export function ExpenseQuickAdd({
  categories,
  walletId,
  onClose,
  onSaved,
}: {
  categories: string[];
  walletId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [digits, setDigits] = useState("");
  const [typed, setTyped] = useState("");
  const [cat, setCat] = useState(categories[0] || "Ăn uống");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [flying, setFlying] = useState(false);

  const amount = Number(digits) || 0;
  const display = amount > 0
    ? `${String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}đ`
    : "0đ";

  const press = (k: string) => {
    setTyped("");
    if (k === "⌫") setDigits((d) => d.slice(0, -1));
    else if (k === "000") setDigits((d) => (d ? (d + "000").slice(0, 12) : ""));
    else setDigits((d) => (d + k).replace(/^0+(?=\d)/, "").slice(0, 12));
  };

  const save = async () => {
    if (amount <= 0) { setErr("Nhập số tiền"); return; }
    if (!walletId) { setErr("Chưa có ví mặc định"); return; }
    setBusy(true); setErr("");
    try {
      await api("/api/life/expenses", {
        method: "POST",
        json: {
          category: cat,
          description: cat,
          amount,
          wallet_id: walletId,
          qty: 1,
          unit: "lần",
        },
      });
      setFlying(true);
      setTimeout(() => { onSaved(); onClose(); }, 420);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "000", "0", "⌫"];

  return (
    <BottomSheet title="Thêm chi tiêu" onClose={onClose}>
      <div class={`num-display ${flying ? "bad" : ""}`} style={flying ? "transform:scale(.4);opacity:.3;transition:all .4s var(--spring)" : ""}>
        {display}
      </div>
      <input
        autoFocus
        inputMode="text"
        aria-label="Số tiền"
        placeholder="Gõ 45k, 1tr5… hoặc bấm số"
        value={typed}
        onInput={(e) => { const v = (e.target as HTMLInputElement).value; setTyped(v); setDigits(String(parseAmount(v) > 0 ? parseAmount(v) : "")); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
      />
      <div class="cat-scroll">
        {(categories.length ? categories : Object.keys(CAT_SHORT)).map((c) => (
          <button type="button" class={`cat-chip ${cat === c ? "on" : ""}`} onClick={() => setCat(c)}>
            <span style="font-size:15px;font-weight:800;color:var(--accent)">{CAT_SHORT[c] || "•"}</span>
            {c}
          </button>
        ))}
      </div>
      <div class="num-pad">
        {keys.map((k) => (
          <button type="button" key={k} onClick={() => press(k)}>{k}</button>
        ))}
      </div>
      {err && <div class="err">{err}</div>}
      <button type="button" class="primary" style="width:100%;padding:12px" disabled={busy || amount <= 0} onClick={save}>
        {busy ? "Đang lưu…" : "Lưu"}
      </button>
    </BottomSheet>
  );
}
