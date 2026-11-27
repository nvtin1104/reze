import { api, openFile, uploadFile } from "../api";
import { Icon } from "../Icon";
import { AuthImg } from "./Files";

export type Att = { id: number; name: string; mime: string; size: number };

/** Attachment list + uploader for a saved note/todo (stored in R2, not forwarded to Telegram). */
export function Attachments({ kind, id, items, onChange }: { kind: "notes" | "todos"; id: number; items: Att[]; onChange: () => void }) {
  const add = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    const r = await uploadFile(f);
    await api(`/api/${kind}/${id}/files`, { method: "POST", json: { file_id: r.id } });
    (e.target as HTMLInputElement).value = "";
    onChange();
  };
  const detach = async (e: Event, fileId: number) => { e.preventDefault(); await api(`/api/${kind}/${id}/files?file_id=${fileId}`, { method: "DELETE" }); onChange(); };
  return (
    <div>
      <div>
        {items.map((a) => a.mime.startsWith("image/")
          ? <span><AuthImg id={a.id} name={a.name} /><a href="#" class="muted" onClick={(e) => detach(e, a.id)}>gỡ</a></span>
          : <div style="margin-top:4px"><a href="#" onClick={(e) => { e.preventDefault(); openFile(a.id, a.name); }}><Icon name="clip" size={14} /> {a.name}</a>{" "}
              <a href="#" class="muted" onClick={(e) => detach(e, a.id)}>gỡ</a></div>)}
      </div>
      <label class="chip" style="margin-top:10px"><Icon name="clip" size={14} /> Đính kèm ảnh/tệp<input type="file" hidden onChange={add} /></label>
    </div>
  );
}
