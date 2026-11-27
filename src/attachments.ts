import { Ctx } from "./config";
import { nowMs } from "./utils";

export type OwnerType = "note" | "todo";
export type AttachRow = { id: number; name: string; mime: string; size: number };

/** Attachment changes count as an edit so the desktop app pulls them. */
async function touchOwner(c: Ctx, type: OwnerType, ownerId: number) {
  const t = nowMs();
  await c.env.DB.prepare(`UPDATE ${type === "note" ? "notes" : "todos"} SET updated_ms=?, mod_ms=? WHERE id=?`)
    .bind(t, t, ownerId).run();
}

export async function attach(c: Ctx, type: OwnerType, ownerId: number, fileId: number) {
  await c.env.DB.prepare("INSERT OR IGNORE INTO attachments(owner_type,owner_id,file_id) VALUES(?,?,?)")
    .bind(type, ownerId, fileId).run();
  await touchOwner(c, type, ownerId);
}

export async function detach(c: Ctx, type: OwnerType, ownerId: number, fileId: number) {
  await c.env.DB.prepare("DELETE FROM attachments WHERE owner_type=? AND owner_id=? AND file_id=?")
    .bind(type, ownerId, fileId).run();
  await touchOwner(c, type, ownerId);
}

export async function listAttachments(c: Ctx, type: OwnerType, ownerId: number): Promise<AttachRow[]> {
  const { results } = await c.env.DB.prepare(
    `SELECT f.id,f.name,f.mime,f.size FROM attachments a JOIN files f ON f.id=a.file_id
     WHERE a.owner_type=? AND a.owner_id=? ORDER BY a.id`,
  ).bind(type, ownerId).all<AttachRow>();
  return results;
}

export async function clearAttachments(c: Ctx, type: OwnerType, ownerId: number) {
  await c.env.DB.prepare("DELETE FROM attachments WHERE owner_type=? AND owner_id=?").bind(type, ownerId).run();
}
