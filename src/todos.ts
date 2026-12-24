import { attach, AttachRow, listAttachments, purgeAttachments } from "./attachments";
import { Ctx, tzOffset } from "./config";
import { ImageThumb, loadImageMap, normColor, NoteColor } from "./notes";
import { nextOccurrence } from "./timeutil";
import { now, nowMs } from "./utils";

export type Todo = {
  id: number;
  title: string;
  body: string;
  color: NoteColor;
  pinned: number;
  archived: number;
  due_ts: number | null;
  remind_ts: number | null;
  done: number;
  notified: number;
  ts: number;
  repeat: string; // none | daily | weekdays | weekly:<mask>
  all_day: number;
  priority: number; // 0 = normal, 1 = urgent
  client_id: string | null;
  updated_ms: number;
  mod_ms: number;
  deleted_ms: number | null;
};

const normPriority = (v: unknown) => (Number(v) === 1 ? 1 : 0);

export const isRepeat = (r: unknown): r is string => typeof r === "string" && /^(none|daily|weekdays|weekly:\d{1,3})$/.test(r);

export async function createTodo(
  c: Ctx,
  p: {
    title: string; body?: string; color?: string; pinned?: boolean;
    due_ts?: number | null; remind_ts?: number | null; repeat?: string; all_day?: boolean;
    priority?: number;
  },
  fileIds: number[] = [],
): Promise<Todo> {
  const ts = now();
  const ms = nowMs();
  const due = p.due_ts ?? null;
  const remind = p.remind_ts ?? due;
  const r = await c.env.DB.prepare(
    "INSERT INTO todos(title,body,color,pinned,archived,due_ts,remind_ts,done,notified,ts,repeat,all_day,priority,updated_ms,mod_ms) VALUES(?,?,?,?,0,?,?,0,0,?,?,?,?,?,?)",
  ).bind(
    p.title.trim(), p.body ?? "", normColor(p.color), p.pinned ? 1 : 0,
    due, remind, ts, isRepeat(p.repeat) ? p.repeat : "none", p.all_day ? 1 : 0,
    normPriority(p.priority), ms, ms,
  ).run();
  const id = r.meta.last_row_id as number;
  for (const f of fileIds) await attach(c, "todo", id, f);
  return (await c.env.DB.prepare("SELECT * FROM todos WHERE id=?").bind(id).first<Todo>())!;
}

/** Reminder for the occurrence at `next`, as long before it as the current one was ("nhắc trước 1 tiếng"). */
export function nextRemind(due: number, remind: number | null, next: number): number | null {
  if (remind === null) return null;
  const at = next - Math.max(0, due - remind);
  return at > now() ? at : next;
}

export async function updateTodo(
  c: Ctx,
  id: number,
  p: {
    title?: string; body?: string; color?: string; pinned?: boolean; archived?: boolean;
    due_ts?: number | null; remind_ts?: number | null; done?: boolean;
    repeat?: string; all_day?: boolean; priority?: number;
  },
): Promise<boolean> {
  const cur = await c.env.DB.prepare("SELECT * FROM todos WHERE id=? AND deleted_ms IS NULL").bind(id).first<Todo>();
  if (!cur) return false;
  // The web editor sends the due time back in whole minutes: the same minute is not a change.
  const sameDue = p.due_ts === undefined || p.due_ts === cur.due_ts
    || (p.due_ts != null && cur.due_ts != null && Math.floor(p.due_ts / 60) === Math.floor(cur.due_ts / 60));
  let due = sameDue ? cur.due_ts : p.due_ts!;
  let remind = p.remind_ts !== undefined ? p.remind_ts : sameDue ? cur.remind_ts : due;
  const repeat = isRepeat(p.repeat) ? p.repeat : cur.repeat;
  let done = p.done !== undefined ? (p.done ? 1 : 0) : cur.done;
  const archived = p.archived !== undefined ? (p.archived ? 1 : 0) : cur.archived;
  const pinned = p.archived === true ? 0 : p.pinned !== undefined ? (p.pinned ? 1 : 0) : cur.pinned;
  const color = p.color !== undefined ? normColor(p.color) : normColor(cur.color);
  const priority = p.priority !== undefined ? normPriority(p.priority) : normPriority(cur.priority);
  // Changing the reminder time re-arms the notification.
  let rearm = remind !== cur.remind_ts || (p.done === false && cur.done === 1);
  // Completing a repeating todo rolls it to its next occurrence instead of closing it.
  if (p.done === true && cur.done === 0 && repeat !== "none" && due) {
    const next = nextOccurrence(due, repeat, now(), tzOffset(c));
    if (next) { remind = nextRemind(due, remind, next); due = next; done = 0; rearm = true; }
  }
  const ms = nowMs();
  await c.env.DB.prepare(
    "UPDATE todos SET title=?,body=?,color=?,pinned=?,archived=?,due_ts=?,remind_ts=?,done=?,notified=?,repeat=?,all_day=?,priority=?,updated_ms=?,mod_ms=? WHERE id=?",
  ).bind(
    p.title !== undefined ? p.title.trim() || cur.title : cur.title,
    p.body !== undefined ? p.body : cur.body,
    color, pinned, archived,
    due, remind, done, rearm ? 0 : cur.notified, repeat,
    p.all_day !== undefined ? (p.all_day ? 1 : 0) : cur.all_day,
    priority, ms, ms, id,
  ).run();
  return true;
}

/** Soft delete (tombstone) so the desktop app learns about it on its next sync and Trash can restore it. */
export async function deleteTodo(c: Ctx, id: number) {
  const ms = nowMs();
  await c.env.DB.prepare("UPDATE todos SET deleted_ms=?, pinned=0, updated_ms=?, mod_ms=? WHERE id=?").bind(ms, ms, ms, id).run();
}

export async function restoreTodo(c: Ctx, id: number): Promise<boolean> {
  const cur = await c.env.DB.prepare("SELECT id FROM todos WHERE id=? AND deleted_ms IS NOT NULL").bind(id).first();
  if (!cur) return false;
  const ms = nowMs();
  await c.env.DB.prepare("UPDATE todos SET deleted_ms=NULL, archived=0, updated_ms=?, mod_ms=? WHERE id=?").bind(ms, ms, id).run();
  return true;
}

export async function purgeTodo(c: Ctx, id: number) {
  await c.env.DB.prepare("DELETE FROM todos WHERE id=?").bind(id).run();
  await purgeAttachments(c, "todo", id);
}

export type TodoFilter = "open" | "done" | "all" | "today" | "archive" | "trash";

export async function listTodos(
  c: Ctx,
  filter: TodoFilter = "open",
  limit = 200,
  endOfToday = 0,
  q = "",
  color = "",
): Promise<(Todo & { files: number; images: ImageThumb[] })[]> {
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const col = normColor(color);
  const where =
    filter === "trash" ? "t.deleted_ms IS NOT NULL"
    : filter === "archive" ? "t.deleted_ms IS NULL AND t.archived=1"
    : filter === "open" ? "t.deleted_ms IS NULL AND t.archived=0 AND t.done=0"
    : filter === "done" ? "t.deleted_ms IS NULL AND t.archived=0 AND t.done=1"
    : filter === "today" ? `t.deleted_ms IS NULL AND t.archived=0 AND t.done=0 AND t.due_ts IS NOT NULL AND t.due_ts<=${Math.floor(endOfToday)}`
    : "t.deleted_ms IS NULL AND t.archived=0";
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, (SELECT COUNT(*) FROM attachments a WHERE a.owner_type='todo' AND a.owner_id=t.id) files
     FROM todos t WHERE ${where}
       AND (?1='' OR t.title LIKE ?2 OR t.body LIKE ?2)
       AND (?3='' OR t.color=?3)
     ORDER BY t.priority DESC, t.pinned DESC, t.done ASC, CASE WHEN t.due_ts IS NULL THEN 1 ELSE 0 END, t.due_ts ASC, t.id DESC LIMIT ?4`,
  ).bind(q, like, col, limit).all<Todo & { files: number }>();
  const imgs = await loadImageMap(c, "todo", results.map((t) => t.id));
  return results.map((t) => ({ ...t, images: imgs.get(t.id) ?? [] }));
}

export async function getTodo(c: Ctx, id: number): Promise<(Todo & { attachments: AttachRow[] }) | null> {
  const t = await c.env.DB.prepare("SELECT * FROM todos WHERE id=? AND deleted_ms IS NULL").bind(id).first<Todo>();
  if (!t) return null;
  return { ...t, attachments: await listAttachments(c, "todo", id) };
}
