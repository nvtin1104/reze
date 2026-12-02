import { useState } from "preact/hooks";
import { api } from "../api";
import { BottomSheet } from "./BottomSheet";

export function TaskQuickAdd({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    const t = title.trim();
    if (!t) return;
    setBusy(true); setErr("");
    try {
      const end = new Date();
      end.setHours(23, 59, 59, 0);
      const due_ts = Math.floor(end.getTime() / 1000);
      // Timed (not all-day) so Telegram cron can remind; default remind in ~30 minutes.
      const remind_ts = Math.min(due_ts, Math.floor(Date.now() / 1000) + 30 * 60);
      await api("/api/todos", {
        method: "POST",
        json: { title: t, priority, due_ts, remind_ts, all_day: false },
      });
      onSaved();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet title="Thêm công việc" onClose={onClose}>
      <label>Tên công việc</label>
      <input
        autoFocus
        value={title}
        placeholder="Việc cần làm hôm nay…"
        onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
      />
      <label>Mức ưu tiên</label>
      <div class="row" style="margin:8px 0 16px">
        <button type="button" class={priority === 0 ? "primary" : ""} onClick={() => setPriority(0)}>Thường</button>
        <button type="button" class={priority === 1 ? "bomb" : ""} onClick={() => setPriority(1)}>Gấp</button>
      </div>
      {err && <div class="err">{err}</div>}
      <button type="button" class="primary" style="width:100%;padding:12px" disabled={busy || !title.trim()} onClick={save}>
        {busy ? "Đang lưu…" : "Thêm"}
      </button>
    </BottomSheet>
  );
}
