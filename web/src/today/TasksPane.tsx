import { useEffect, useState } from "preact/hooks";
import { api, fmtTs } from "../api";
import { Icon } from "../Icon";
import { burstConfetti, haptic } from "./confetti";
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
      .then((r) => { setList(r.todos); setTz(r.tz); })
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
    await api(`/api/todos/${t.id}`, { method: "PUT", json: { done: !t.done } });
    onChanged();
    load();
  };

  const remove = async (t: TodayTodo) => {
    await api(`/api/todos/${t.id}`, { method: "DELETE" });
    onChanged();
    load();
  };

  return (
    <div class="bento" style="max-width:720px">
      <div class="page-head" style="margin-bottom:4px">
        <h2 style="font-size:22px">Công việc</h2>
      </div>
      <div class="seg" style="justify-content:center">
        {([["open", "Đang mở"], ["today", "Hôm nay"], ["done", "Xong"], ["all", "Tất cả"]] as const).map(([k, l]) => (
          <button type="button" class={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      {err && <div class="err">{err}</div>}
      <div class="bento-cell" style="padding:10px 12px">
        {list.length === 0 ? (
          <div class="empty">Không có công việc</div>
        ) : list.map((t) => (
          <SwipeItem key={t.id} onDelete={() => remove(t)}>
            <div class="task-row" style="padding:12px 10px;border:0;margin:0" onClick={() => onOpen(t)}>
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
