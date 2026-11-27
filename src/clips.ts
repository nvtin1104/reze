import { Ctx } from "./config";
import { now } from "./utils";

/** Clipboard history shared by the PC app (Ctrl+C), the bot (/copy) and the web. */
export type Clip = { id: number; text: string; src: string; ts: number };

export const MAX_CLIP_CHARS = 20_000;
/** Older clips beyond this many are dropped. */
const KEEP = 500;

export const clipSrc = (s: unknown): "pc" | "telegram" | "web" =>
  s === "pc" || s === "telegram" ? s : "web";

/**
 * Store a clip. Copying the same text again just bumps the newest row instead of adding a duplicate,
 * so a retried push from the PC app is harmless. Returns null for empty text.
 */
export async function addClip(c: Ctx, text: string, src: string): Promise<Clip | null> {
  const t = text.slice(0, MAX_CLIP_CHARS);
  if (!t.trim()) return null;
  const db = c.env.DB;
  const ts = now();
  const last = await db.prepare("SELECT id,text,src FROM clips ORDER BY id DESC LIMIT 1").first<Clip>();
  if (last && last.text === t) {
    await db.prepare("UPDATE clips SET ts=? WHERE id=?").bind(ts, last.id).run();
    return { id: last.id, text: t, src: last.src, ts };
  }
  const r = await db.prepare("INSERT INTO clips(text,src,ts) VALUES(?,?,?)").bind(t, clipSrc(src), ts).run();
  const id = r.meta.last_row_id as number;
  if (id > KEEP) await db.prepare("DELETE FROM clips WHERE id <= ?").bind(id - KEEP).run();
  return { id, text: t, src: clipSrc(src), ts };
}

/** Clips with id > after, oldest first (the PC app pulls with this). */
export async function clipsAfter(c: Ctx, after: number, limit = 100): Promise<Clip[]> {
  const { results } = await c.env.DB.prepare("SELECT id,text,src,ts FROM clips WHERE id>? ORDER BY id ASC LIMIT ?")
    .bind(after, limit).all<Clip>();
  return results;
}

/** Newest clips first. */
export async function recentClips(c: Ctx, limit = 10): Promise<Clip[]> {
  const { results } = await c.env.DB.prepare("SELECT id,text,src,ts FROM clips ORDER BY id DESC LIMIT ?")
    .bind(limit).all<Clip>();
  return results;
}

export async function deleteClip(c: Ctx, id: number) {
  await c.env.DB.prepare("DELETE FROM clips WHERE id=?").bind(id).run();
}
