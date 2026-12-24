import { useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";
import { toast } from "../toast";
import { burstConfetti, haptic } from "./confetti";

export type TodayTodo = {
  id: number;
  title: string;
  body?: string;
  priority?: number;
  done: number;
  due_ts?: number | null;
};

export function TodayTasks({
  todos,
  onChange,
  onOpen,
}: {
  todos: TodayTodo[];
  onChange: () => void;
  onOpen: (t: TodayTodo) => void;
}) {
  const [collapsing, setCollapsing] = useState<number | null>(null);

  const complete = async (t: TodayTodo, ev: Event) => {
    ev.stopPropagation();
    const el = ev.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    burstConfetti(r.left + r.width / 2, r.top + r.height / 2);
    haptic(18);
    setCollapsing(t.id);
    try {
      await api(`/api/todos/${t.id}`, { method: "PUT", json: { done: true } });
      setTimeout(() => { setCollapsing(null); onChange(); }, 320);
    } catch (e) {
      setCollapsing(null);
      toast("Chưa lưu được: " + (e as Error).message);
    }
  };

  return (
    <div class="bento-cell">
      <h3>Công việc hôm nay</h3>
      {todos.length === 0 ? (
        <div class="empty" style="padding:20px 8px">Không còn việc nào - thảnh thơi đi.</div>
      ) : (
        todos.map((t) => (
          <div
            key={t.id}
            class={`task-row ${collapsing === t.id ? "collapsing" : ""}`}
            onClick={() => onOpen(t)}
            style="cursor:pointer"
          >
            <button
              type="button"
              class="task-check"
              aria-label="Hoàn thành"
              onClick={(e) => complete(t, e)}
            />
            <span class={`task-title ${t.priority === 1 ? "urgent" : ""}`}>{t.title}</span>
            {t.priority === 1 && <span class="badge-urgent">Gấp</span>}
          </div>
        ))
      )}
    </div>
  );
}

export function TaskDetail({
  todo,
  onClose,
  onChanged,
}: {
  todo: TodayTodo;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [title, setTitle] = useState(todo.title);
  const [priority, setPriority] = useState(todo.priority === 1 ? 1 : 0);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api(`/api/todos/${todo.id}`, { method: "PUT", json: { title: title.trim() || todo.title, priority } });
      onChanged();
      onClose();
    } catch (e) {
      toast("Chưa lưu được: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try { await api(`/api/todos/${todo.id}`, { method: "DELETE" }); }
    catch (e) { toast("Chưa xóa được: " + (e as Error).message); return; }
    onChanged();
    onClose();
    toast(`Đã xóa "${todo.title}"`, async () => { await api(`/api/todos/${todo.id}/restore`, { method: "POST" }); onChanged(); });
  };

  return (
    <div class="task-expand-bg" onClick={onClose}>
      <div class="task-expand" onClick={(e) => e.stopPropagation()}>
        <div class="row" style="margin-bottom:12px">
          <h3 style="margin:0;flex:1;text-transform:none;letter-spacing:0;color:var(--fg);font-size:16px">Chi tiết</h3>
          <button type="button" class="icon ghost" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        <label>Tiêu đề</label>
        <input value={title} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} />
        <label>Ưu tiên</label>
        <div class="row" style="margin:8px 0 16px">
          <button type="button" class={priority === 0 ? "primary" : ""} onClick={() => setPriority(0)}>Thường</button>
          <button type="button" class={priority === 1 ? "bomb" : ""} onClick={() => setPriority(1)}>Gấp</button>
        </div>
        {todo.body && <p class="muted" style="white-space:pre-wrap">{todo.body}</p>}
        <div class="row" style="margin-top:16px">
          <button type="button" class="danger" onClick={remove}><Icon name="trash" size={16} /> Xóa</button>
          <span class="grow" />
          <button type="button" class="primary" disabled={busy} onClick={save}>{busy ? "…" : "Lưu"}</button>
        </div>
      </div>
    </div>
  );
}
