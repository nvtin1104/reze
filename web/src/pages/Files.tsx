import { useEffect, useState } from "preact/hooks";
import { api, fileUrl, fmtSize, openFile, uploadFile } from "../api";
import { Icon } from "../Icon";

type F = { id: number; name: string; mime: string; size: number; dir: string; ts: number };

export function AuthImg({ id, name }: { id: number; name: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => { let u = ""; fileUrl(id).then((x) => { u = x; setSrc(x); }).catch(() => {}); return () => { if (u) URL.revokeObjectURL(u); }; }, [id]);
  return src ? <img class="thumb" src={src} alt={name} onClick={() => window.open(src)} /> : <span class="muted">…</span>;
}

export function Files() {
  const [files, setFiles] = useState<F[]>([]);
  const [err, setErr] = useState("");
  const load = () => api<{ files: F[] }>("/api/files").then((r) => setFiles(r.files)).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const up = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try { await uploadFile(f, { toTelegram: true }); load(); } catch (x) { setErr((x as Error).message); }
    (e.target as HTMLInputElement).value = "";
  };

  return (
    <div>
      <div class="page-head"><h2>Tệp</h2>
        <label class="chip" style="margin:0;padding:9px 16px"><Icon name="upload" size={16} /> Tải lên (gửi cả sang Telegram)<input type="file" hidden onChange={up} /></label></div>
      {err && <div class="err">{err}</div>}
      <div class="card">
        {!files.length && <div class="empty"><Icon name="folder" size={40} /><div><b>Chưa có tệp nào</b></div><div class="muted">Tệp bạn gửi cho bot hoặc tải lên sẽ hiện ở đây.</div></div>}
        {files.map((f) => (
          <div class="item">
            <div class="grow">
              <div class="title">{f.name}</div>
              <div class="muted">{fmtSize(f.size)} · {f.dir === "in" ? "nhận từ Telegram" : "đã tải lên"}</div>
              {f.mime.startsWith("image/") && <AuthImg id={f.id} name={f.name} />}
            </div>
            <button class="icon" onClick={() => openFile(f.id, f.name)} title="Tải về" aria-label="Tải về"><Icon name="download" size={18} /></button>
            <button class="icon danger" onClick={async () => { if (confirm("Xóa tệp này?")) { await api(`/api/files/${f.id}`, { method: "DELETE" }); load(); } }} title="Xóa" aria-label="Xóa"><Icon name="trash" size={18} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
