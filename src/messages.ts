import { Ctx } from "./config";
import { now } from "./utils";

export type MsgRow = {
  id: number;
  dir: "in" | "out";
  src: string;
  text: string;
  ts: number;
  file_id: number | null;
  file_name: string | null;
  file_size: number | null;
  file_mime: string | null;
};

export async function saveMsg(
  c: Ctx,
  chat: string,
  dir: "in" | "out",
  src: string,
  text: string,
  fileId: number | null = null,
): Promise<MsgRow> {
  const ts = now();
  const r = await c.env.DB.prepare("INSERT INTO messages(chat_id,dir,src,text,ts,file_id) VALUES(?,?,?,?,?,?)")
    .bind(chat, dir, src, text, ts, fileId).run();
  const id = r.meta.last_row_id as number;
  if (fileId) {
    const f = await c.env.DB.prepare("SELECT name,size,mime FROM files WHERE id=?")
      .bind(fileId).first<{ name: string; size: number; mime: string }>();
    return {
      id, dir, src, text, ts, file_id: fileId,
      file_name: f?.name ?? null, file_size: f?.size ?? null, file_mime: f?.mime ?? null,
    };
  }
  return { id, dir, src, text, ts, file_id: null, file_name: null, file_size: null, file_mime: null };
}
