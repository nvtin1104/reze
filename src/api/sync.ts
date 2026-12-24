import { AttachRow } from "../attachments";
import { Ctx, getS } from "../config";
import { dropNoteIndex } from "../ai/rag";
import { Note, noteTitle, reindex } from "../notes";
import { isRepeat, Todo } from "../todos";
import { json, now, nowMs } from "../utils";

// Wire format for the desktop app: every timestamp is epoch **milliseconds**.
//   updated_ms = logical edit time (conflict resolution: newest wins, ties go to the push)
//   mod_ms     = server write time (the `since` cursor)
// Deletes are soft (tombstones, `deleted: true`) so offline clients still hear about them.

const PAGE = 300;
const sec = (ms: number | null | undefined) => (ms == null ? null : Math.floor(ms / 1000));

const noteOut = (n: Note, attachments: AttachRow[]) => ({
  id: n.id, client_id: n.client_id, title: n.title, body: n.body,
  created_ms: n.ts * 1000, updated_ms: n.updated_ms, deleted: n.deleted_ms != null, attachments,
});

const todoOut = (t: Todo & { files?: number }) => ({
  id: t.id, client_id: t.client_id, title: t.title, body: t.body,
  due_ms: t.due_ts == null ? null : t.due_ts * 1000,
  remind_ms: t.remind_ts == null ? null : t.remind_ts * 1000,
  all_day: !!t.all_day, repeat: t.repeat, done: !!t.done, notified: !!t.notified,
  priority: t.priority === 1 ? 1 : 0,
  created_ms: t.ts * 1000, updated_ms: t.updated_ms, deleted: t.deleted_ms != null, files: t.files ?? 0,
});

/** Complete a full page with the remaining rows of its last `mod_ms`. */
async function wholeMs<T extends { id: number; mod_ms: number }>(
  page: T[],
  rest: (ms: number, ids: string) => Promise<{ results: T[] }>,
): Promise<T[]> {
  if (page.length < PAGE) return page;
  const ms = page[page.length - 1].mod_ms;
  const same = page.filter((r) => r.mod_ms === ms).map((r) => r.id);
  return [...page, ...(await rest(ms, JSON.stringify(same))).results];
}

async function pull(c: Ctx, since: number) {
  const t0 = nowMs();
  const db = c.env.DB;
  const [nr, tr] = await Promise.all([
    db.prepare("SELECT * FROM notes WHERE mod_ms>? ORDER BY mod_ms LIMIT ?").bind(since, PAGE).all<Note>(),
    db.prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM attachments a WHERE a.owner_type='todo' AND a.owner_id=t.id) files
       FROM todos t WHERE t.mod_ms>? ORDER BY t.mod_ms LIMIT ?`,
    ).bind(since, PAGE).all<Todo & { files: number }>(),
  ]);
  // Rows changed in the same millisecond must not be split by a page, or the cursor could never get past them.
  const notes = await wholeMs(nr.results, (ms, ids) =>
    db.prepare("SELECT * FROM notes WHERE mod_ms=? AND id NOT IN (SELECT value FROM json_each(?))").bind(ms, ids).all<Note>());
  const todos = await wholeMs(tr.results, (ms, ids) =>
    db.prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM attachments a WHERE a.owner_type='todo' AND a.owner_id=t.id) files
       FROM todos t WHERE t.mod_ms=? AND t.id NOT IN (SELECT value FROM json_each(?))`,
    ).bind(ms, ids).all<Todo & { files: number }>());
  const atts = new Map<number, AttachRow[]>();
  if (notes.length) {
    const { results } = await db.prepare(
      `SELECT a.owner_id, f.id, f.name, f.mime, f.size FROM attachments a JOIN files f ON f.id=a.file_id
       WHERE a.owner_type='note' AND a.owner_id IN (SELECT value FROM json_each(?)) ORDER BY a.id`,
    ).bind(JSON.stringify(notes.map((n) => n.id))).all<AttachRow & { owner_id: number }>();
    for (const r of results) {
      const list = atts.get(r.owner_id) ?? [];
      list.push({ id: r.id, name: r.name, mime: r.mime, size: r.size });
      atts.set(r.owner_id, list);
    }
  }
  // A full page means there may be more: resume after the last row (overlap between the two lists is harmless, merges are idempotent).
  const cursors: number[] = [];
  if (nr.results.length === PAGE) cursors.push(notes[notes.length - 1].mod_ms);
  if (tr.results.length === PAGE) cursors.push(todos[todos.length - 1].mod_ms);
  const more = cursors.length > 0;
  return {
    now: t0,
    more,
    // Re-read the last 2s next time so a write racing this query is never missed.
    next_since: more ? Math.min(...cursors) : t0 - 2000,
    notes: notes.map((n) => noteOut(n, atts.get(n.id) ?? [])),
    todos: todos.map(todoOut),
  };
}

type PushNote = { id?: number | null; client_id?: string; title?: string; body?: string; deleted?: boolean; updated_ms?: number; created_ms?: number };
type PushTodo = PushNote & {
  due_ms?: number | null; remind_ms?: number | null; all_day?: boolean; repeat?: string; done?: boolean; notified?: boolean;
  priority?: number;
};
type PushAck = { client_id: string | null; id: number | null; applied: boolean; updated_ms: number };

const clampMs = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, nowMs() + 60_000) : nowMs();
};

async function findRow<T>(c: Ctx, table: "notes" | "todos", id?: number | null, clientId?: string): Promise<T | null> {
  if (id) {
    const r = await c.env.DB.prepare(`SELECT * FROM ${table} WHERE id=?`).bind(id).first<T>();
    if (r) return r;
  }
  if (clientId) return c.env.DB.prepare(`SELECT * FROM ${table} WHERE client_id=?`).bind(clientId).first<T>();
  return null;
}

async function pushNote(c: Ctx, it: PushNote): Promise<PushAck> {
  const upd = clampMs(it.updated_ms);
  const cid = it.client_id || null;
  const row = await findRow<Note>(c, "notes", it.id, it.client_id);
  const mod = nowMs();
  if (!row) {
    if (it.deleted) return { client_id: cid, id: null, applied: false, updated_ms: upd };
    const title = noteTitle(it.title ?? "", it.body ?? "");
    const r = await c.env.DB.prepare(
      "INSERT INTO notes(title,body,ts,updated_ts,client_id,updated_ms,mod_ms) VALUES(?,?,?,?,?,?,?)",
    ).bind(title, it.body ?? "", sec(it.created_ms) ?? now(), now(), cid, upd, mod).run();
    const id = r.meta.last_row_id as number;
    await reindex(c, { id, title, body: it.body ?? "" });
    return { client_id: cid, id, applied: true, updated_ms: upd };
  }
  if (upd < row.updated_ms) return { client_id: row.client_id, id: row.id, applied: false, updated_ms: row.updated_ms };
  if (it.deleted) {
    await c.env.DB.prepare("UPDATE notes SET deleted_ms=?, updated_ms=?, mod_ms=? WHERE id=?").bind(mod, upd, mod, row.id).run();
    await dropNoteIndex(c, row.id);
  } else {
    const title = noteTitle(it.title ?? row.title, it.body ?? row.body);
    const body = it.body ?? row.body;
    await c.env.DB.prepare(
      "UPDATE notes SET title=?,body=?,updated_ts=?,client_id=COALESCE(client_id,?),deleted_ms=NULL,updated_ms=?,mod_ms=? WHERE id=?",
    ).bind(title, body, now(), cid, upd, mod, row.id).run();
    await reindex(c, { id: row.id, title, body });
  }
  return { client_id: row.client_id ?? cid, id: row.id, applied: true, updated_ms: upd };
}

async function pushTodo(c: Ctx, it: PushTodo): Promise<PushAck> {
  const upd = clampMs(it.updated_ms);
  const cid = it.client_id || null;
  const row = await findRow<Todo>(c, "todos", it.id, it.client_id);
  const mod = nowMs();
  const repeat = isRepeat(it.repeat) ? it.repeat : "none";
  const due = it.due_ms == null ? null : sec(it.due_ms);
  const remind = it.remind_ms == null ? due : sec(it.remind_ms);
  if (!row) {
    if (it.deleted || !(it.title ?? "").trim()) return { client_id: cid, id: null, applied: false, updated_ms: upd };
    const priority = it.priority === 1 ? 1 : 0;
    const r = await c.env.DB.prepare(
      "INSERT INTO todos(title,body,due_ts,remind_ts,done,notified,ts,repeat,all_day,priority,client_id,updated_ms,mod_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(it.title!.trim(), it.body ?? "", due, remind, it.done ? 1 : 0, it.notified ? 1 : 0, sec(it.created_ms) ?? now(),
      repeat, it.all_day ? 1 : 0, priority, cid, upd, mod).run();
    return { client_id: cid, id: r.meta.last_row_id as number, applied: true, updated_ms: upd };
  }
  if (upd < row.updated_ms) return { client_id: row.client_id, id: row.id, applied: false, updated_ms: row.updated_ms };
  if (it.deleted) {
    await c.env.DB.prepare("UPDATE todos SET deleted_ms=?, updated_ms=?, mod_ms=? WHERE id=?").bind(mod, upd, mod, row.id).run();
  } else {
    const priority = it.priority !== undefined ? (it.priority === 1 ? 1 : 0) : (row.priority === 1 ? 1 : 0);
    await c.env.DB.prepare(
      `UPDATE todos SET title=?,body=?,due_ts=?,remind_ts=?,done=?,notified=?,repeat=?,all_day=?,priority=?,
         client_id=COALESCE(client_id,?),deleted_ms=NULL,updated_ms=?,mod_ms=? WHERE id=?`,
    ).bind((it.title ?? row.title).trim() || row.title, it.body ?? row.body, due, remind, it.done ? 1 : 0, it.notified ? 1 : 0,
      repeat, it.all_day ? 1 : 0, priority, cid, upd, mod, row.id).run();
  }
  return { client_id: row.client_id ?? cid, id: row.id, applied: true, updated_ms: upd };
}

export async function syncApi(req: Request, c: Ctx, url: URL): Promise<Response> {
  if (req.method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
    return json({ ok: true, tz: Number(getS(c, "timezone")) || 7, ...(await pull(c, since)) });
  }
  if (req.method === "POST") {
    const b = (await req.json()) as { notes?: PushNote[]; todos?: PushTodo[] };
    const notes: PushAck[] = [];
    const todos: PushAck[] = [];
    // Sequential on purpose: tiny batches, and a failure on one item must not lose the acks of the others.
    for (const n of (b.notes ?? []).slice(0, 200)) notes.push(await pushNote(c, n).catch((e) => (console.error("push note", e), { client_id: n.client_id ?? null, id: null, applied: false, updated_ms: 0 })));
    for (const t of (b.todos ?? []).slice(0, 200)) todos.push(await pushTodo(c, t).catch((e) => (console.error("push todo", e), { client_id: t.client_id ?? null, id: null, applied: false, updated_ms: 0 })));
    return json({ ok: true, notes, todos });
  }
  return json({ error: "method not allowed" }, 405);
}
