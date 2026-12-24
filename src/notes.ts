import { attach, AttachRow, listAttachments, purgeAttachments } from "./attachments";
import { Ctx, getS } from "./config";
import { dropNoteIndex, indexNote } from "./ai/rag";
import { now, nowMs } from "./utils";

export type NoteKind = "text" | "checklist";
export type NoteColor = "" | "ivory" | "mint" | "yellow" | "sage" | "peach";
export type NoteView = "active" | "archive" | "trash";
export type ImageThumb = { id: number; name: string };

export type Note = {
  id: number;
  title: string;
  body: string;
  kind: NoteKind;
  color: NoteColor;
  pinned: number;
  archived: number;
  ts: number;
  updated_ts: number;
  client_id: string | null;
  updated_ms: number;
  mod_ms: number;
  deleted_ms: number | null;
};

const VALID_COLORS = new Set(["", "ivory", "mint", "yellow", "sage", "peach"]);
export const normKind = (k?: string): NoteKind => (k === "checklist" ? "checklist" : "text");
export const normColor = (c?: string): NoteColor => (c && VALID_COLORS.has(c) ? (c as NoteColor) : "");

export async function reindex(c: Ctx, n: Pick<Note, "id" | "title" | "body">) {
  if (getS(c, "rag_enabled") !== "1") return;
  try {
    await indexNote(c, n.id, n.title, n.body);
  } catch (e) {
    console.error("rag index", e); // never block saving a note on an embedding failure
  }
}

export const noteTitle = (title: string, body: string) =>
  title.trim() || body.trim().replace(/^-\s*\[[ xX]\]\s*/, "").split("\n")[0].slice(0, 60) || "Ghi chú";

export async function createNote(
  c: Ctx,
  title: string,
  body: string,
  fileIds: number[] = [],
  opts: { kind?: string; color?: string; pinned?: boolean } = {},
): Promise<Note> {
  const ts = now();
  const ms = nowMs();
  const t = title.trim() || (fileIds.length && !body.trim() ? "" : noteTitle(title, body));
  const kind = normKind(opts.kind);
  const color = normColor(opts.color);
  const pinned = opts.pinned ? 1 : 0;
  const r = await c.env.DB.prepare(
    "INSERT INTO notes(title,body,kind,color,pinned,archived,ts,updated_ts,updated_ms,mod_ms) VALUES(?,?,?,?,?,0,?,?,?,?)",
  ).bind(t, body, kind, color, pinned, ts, ts, ms, ms).run();
  const id = r.meta.last_row_id as number;
  for (const f of fileIds) await attach(c, "note", id, f);
  const n = (await c.env.DB.prepare("SELECT * FROM notes WHERE id=?").bind(id).first<Note>())!;
  await reindex(c, n);
  return n;
}

export async function updateNote(
  c: Ctx,
  id: number,
  p: { title?: string; body?: string; kind?: string; color?: string; pinned?: boolean; archived?: boolean },
): Promise<Note | null> {
  const cur = await c.env.DB.prepare("SELECT * FROM notes WHERE id=? AND deleted_ms IS NULL").bind(id).first<Note>();
  if (!cur) return null;
  const ms = nowMs();
  const archived = p.archived !== undefined ? (p.archived ? 1 : 0) : cur.archived;
  // Archiving unpins the note, matching Google Keep behavior.
  const pinned = p.archived === true ? 0 : p.pinned !== undefined ? (p.pinned ? 1 : 0) : cur.pinned;
  const n: Note = {
    ...cur,
    title: p.title !== undefined ? p.title.trim() : cur.title,
    body: p.body !== undefined ? p.body : cur.body,
    kind: p.kind !== undefined ? normKind(p.kind) : normKind(cur.kind),
    color: p.color !== undefined ? normColor(p.color) : normColor(cur.color),
    pinned,
    archived,
    updated_ts: now(),
    updated_ms: ms,
    mod_ms: ms,
  };
  await c.env.DB.prepare(
    "UPDATE notes SET title=?,body=?,kind=?,color=?,pinned=?,archived=?,updated_ts=?,updated_ms=?,mod_ms=? WHERE id=?",
  ).bind(n.title, n.body, n.kind, n.color, n.pinned, n.archived, n.updated_ts, ms, ms, id).run();
  if (p.title !== undefined || p.body !== undefined) await reindex(c, n);
  return n;
}

/** Soft delete (tombstone) so the desktop app learns about it on its next sync and Trash can restore it. */
export async function deleteNote(c: Ctx, id: number) {
  const ms = nowMs();
  await c.env.DB.prepare("UPDATE notes SET deleted_ms=?, pinned=0, updated_ms=?, mod_ms=? WHERE id=?").bind(ms, ms, ms, id).run();
  await dropNoteIndex(c, id);
}

export async function restoreNote(c: Ctx, id: number): Promise<boolean> {
  const cur = await c.env.DB.prepare("SELECT * FROM notes WHERE id=? AND deleted_ms IS NOT NULL").bind(id).first<Note>();
  if (!cur) return false;
  const ms = nowMs();
  await c.env.DB.prepare("UPDATE notes SET deleted_ms=NULL, archived=0, updated_ms=?, mod_ms=? WHERE id=?").bind(ms, ms, id).run();
  await reindex(c, cur);
  return true;
}

export async function purgeNote(c: Ctx, id: number) {
  await c.env.DB.prepare("DELETE FROM notes WHERE id=?").bind(id).run();
  await purgeAttachments(c, "note", id);
  await dropNoteIndex(c, id);
}

export async function loadImageMap(c: Ctx, ownerType: "note" | "todo", ids: number[]): Promise<Map<number, ImageThumb[]>> {
  const map = new Map<number, ImageThumb[]>();
  if (!ids.length) return map;
  // One JSON parameter: D1 takes at most 100 bound parameters, a list can hold more rows than that.
  const { results } = await c.env.DB.prepare(
    `SELECT a.owner_id, f.id, f.name FROM attachments a JOIN files f ON f.id=a.file_id
     WHERE a.owner_type=? AND f.mime LIKE 'image/%' AND a.owner_id IN (SELECT value FROM json_each(?))
     ORDER BY a.id ASC`,
  ).bind(ownerType, JSON.stringify(ids)).all<{ owner_id: number; id: number; name: string }>();
  for (const r of results) {
    const arr = map.get(r.owner_id) ?? [];
    if (arr.length < 4) arr.push({ id: r.id, name: r.name });
    map.set(r.owner_id, arr);
  }
  return map;
}

export async function listNotes(
  c: Ctx,
  q = "",
  limit = 150,
  view: NoteView = "active",
  color = "",
): Promise<(Note & { files: number; images: ImageThumb[] })[]> {
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const whereView =
    view === "trash" ? "n.deleted_ms IS NOT NULL"
    : view === "archive" ? "n.deleted_ms IS NULL AND n.archived=1"
    : "n.deleted_ms IS NULL AND n.archived=0";
  const col = normColor(color);
  const { results } = await c.env.DB.prepare(
    `SELECT n.*, (SELECT COUNT(*) FROM attachments a WHERE a.owner_type='note' AND a.owner_id=n.id) files
     FROM notes n WHERE ${whereView}
       AND (?1='' OR n.title LIKE ?2 OR n.body LIKE ?2)
       AND (?3='' OR n.color=?3)
     ORDER BY n.pinned DESC, n.updated_ms DESC LIMIT ?4`,
  ).bind(q, like, col, limit).all<Note & { files: number }>();
  const imgs = await loadImageMap(c, "note", results.map((n) => n.id));
  return results.map((n) => ({ ...n, images: imgs.get(n.id) ?? [] }));
}

export async function getNote(c: Ctx, id: number): Promise<(Note & { attachments: AttachRow[] }) | null> {
  const n = await c.env.DB.prepare("SELECT * FROM notes WHERE id=? AND deleted_ms IS NULL").bind(id).first<Note>();
  if (!n) return null;
  return { ...n, attachments: await listAttachments(c, "note", id) };
}
