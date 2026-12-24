import { useEffect, useState } from "preact/hooks";
import { api, fmtTs } from "../api";
import { Icon } from "../Icon";
import { burstConfetti, haptic } from "./confetti";
import { LoadError, toast } from "../toast";
import { SwipeItem } from "./SwipeItem";
import { TodayTodo } from "./TodayTasks";

export function TasksPane({
  refreshKey,
  onChanged,
  onOpen,
}: {
  refreshKey: number;
  onChanged: () => void;
  onOpen: (t: TodayTodo) => void;
}) {
  const [filter, setFilter] = useState<"open" | "today" | "done" | "all">("open");
  const [list, setList] = useState<TodayTodo[]>([]);
  const [tz, setTz] = useState(7);
  const [err, setErr] = useState("");

  const load = () => {
    api<{ todos: TodayTodo[]; tz: number }>(`/api/todos?filter=${filter}`)
      .then((r) => { setList(r.todos); setTz(r.tz); setErr(""); })
      .catch((e) => setErr((e as Error).message));
  };

  useEffect(() => { load(); }, [filter, refreshKey]);

  const toggleDone = async (t: TodayTodo, ev: Event) => {
    ev.stopPropagation();
    if (!t.done) {
      const el = ev.currentTarget as HTMLElement;
      const r = el.getBoundingClientRect();
      burstConfetti(r.left + r.width / 2, r.top);
      haptic(16);
    }
    try { await api(`/api/todos/${t.id}`, { method: "PUT", json: { done: !t.done } }); }
    catch (e) { toast("Chưa lưu được: " + (e as Error).message); return; }
    onChanged();
    load();
  };

  const remove = async (t: TodayTodo) => {
    try { await api(`/api/todos/${t.id}`, { method: "DELETE" }); }
    catch (e) { toast("Chưa xóa được: " + (e as Error).message); return; }
    onChanged();
    load();
    toast(`Đã xóa "${t.title}"`, async () => { await api(`/api/todos/${t.id}/restore`, { method: "POST" }); onChanged(); load(); });
  };

  return (
    <div class="bento">
      <div class="page-head" style="margin-bottom:2px">
        <h2>Công việc</h2>
      </div>
      <div class="seg">
        {([["open", "Đang mở"], ["today", "Hôm nay"], ["done", "Xong"], ["all", "Tất cả"]] as const).map(([k, l]) => (
          <button type="button" class={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      {err && <LoadError text={err} onRetry={load} />}
      <div class="bento-cell" style="padding:6px 10px">
        {list.length === 0 && err ? null : list.length === 0 ? (
          <div class="empty">Không có công việc</div>
        ) : list.map((t) => (
          <SwipeItem key={t.id} onDelete={() => remove(t)}>
            <div class="task-row" style="padding:8px 6px;border:0;margin:0" onClick={() => onOpen(t)}>
              <button
                type="button"
                class={`task-check ${t.done ? "on" : ""}`}
                onClick={(e) => toggleDone(t, e)}
                aria-label="Hoàn thành"
              >
                {!!t.done && <Icon name="check" size={12} />}
              </button>
              <div class="grow" style="min-width:0">
                <div class={`task-title ${t.priority === 1 ? "urgent" : ""} ${t.done ? "line-through" : ""}`}>{t.title}</div>
                {t.due_ts ? <div class="muted" style="font-size:12px">{fmtTs(t.due_ts, tz)}</div> : null}
              </div>
              {t.priority === 1 && <span class="badge-urgent">Gấp</span>}
            </div>
          </SwipeItem>
        ))}
      </div>
    </div>
  );
}
