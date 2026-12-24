import { useEffect, useState } from "preact/hooks";
import { api, fmtSize, openFile, uploadFile, useFileUrl } from "../api";
import { Icon } from "../Icon";
import { LoadError } from "../toast";

type F = { id: number; name: string; mime: string; size: number; dir: string; ts: number };

export function AuthImg({ id, name }: { id: number; name: string }) {
  const [box, src] = useFileUrl(id);
  return src ? <img class="thumb" src={src} alt={name} onClick={() => window.open(src)} /> : <span ref={box} class="muted">…</span>;
}

export function Files({ active = true }: { active?: boolean }) {
  const [files, setFiles] = useState<F[]>([]);
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const load = () => api<{ files: F[] }>("/api/files").then((r) => { setFiles(r.files); setLoadErr(""); }).catch((e) => setLoadErr(e.message));
  useEffect(() => { if (active) load(); }, [active]);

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
      {loadErr && <LoadError text={loadErr} onRetry={load} />}
      <div class="card">
        {!files.length && !loadErr && <div class="empty"><Icon name="folder" size={40} /><div><b>Chưa có tệp nào</b></div><div class="muted">Tệp bạn gửi cho bot hoặc tải lên sẽ hiện ở đây.</div></div>}
        {files.map((f) => (
          <div class="item">
            <div class="grow">
              <div class="title">{f.name}</div>
              <div class="muted">{fmtSize(f.size)} · {f.dir === "in" ? "nhận từ Telegram" : "đã tải lên"}</div>
              {f.mime.startsWith("image/") && <AuthImg id={f.id} name={f.name} />}
            </div>
            <button class="icon" onClick={() => openFile(f.id, f.name)} title="Tải về" aria-label="Tải về"><Icon name="download" size={18} /></button>
            <button class="icon danger" onClick={async () => { if (confirm("Xóa hẳn tệp này? Không thể khôi phục.")) { try { await api(`/api/files/${f.id}`, { method: "DELETE" }); load(); } catch (x) { setErr((x as Error).message); } } }} title="Xóa" aria-label="Xóa"><Icon name="trash" size={18} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
