import { useEffect, useRef, useState } from "preact/hooks";
import { api, fmtTs, uploadFile } from "../api";
import { checklistToText, textToChecklist, toggleChecklistAt } from "../checklist";
import { Icon } from "../Icon";
import { LoadError, toast } from "../toast";
import { Att, Attachments } from "./Attachments";
import { CardChecklist, CardImages, ChecklistEditor, colorClass, ColorPicker, ImageThumb, KEEP_COLORS, NoteColor } from "./KeepToolbar";

type NoteKind = "text" | "checklist";
type NoteView = "active" | "archive" | "trash";

type Note = {
  id: number;
  title: string;
  body: string;
  kind?: NoteKind;
  color?: NoteColor;
  pinned?: number;
  archived?: number;
  updated_ts: number;
  files?: number;
  images?: ImageThumb[];
  attachments?: Att[];
};

const LAYOUT_KEY = "reze_keep_layout";
const readLayout = (): "grid" | "list" => {
  try { return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid"; } catch { return "grid"; }
};

export function Notes({ active = true, onGo }: { active?: boolean; onGo: (tab: string) => void }) {
  const [view, setView] = useState<NoteView>("active");
  const [list, setList] = useState<Note[]>([]);
  const [q, setQ] = useState("");
  const [colorFilter, setColorFilter] = useState<NoteColor>("");
  const [layout, setLayout] = useState<"grid" | "list">(readLayout);
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [tz, setTz] = useState(7);

  // Quick composer state
  const [compOpen, setCompOpen] = useState(false);
  const [compKind, setCompKind] = useState<NoteKind>("text");
  const [compTitle, setCompTitle] = useState("");
  const [compBody, setCompBody] = useState("");
  const [compColor, setCompColor] = useState<NoteColor>("ivory");
  const [compPinned, setCompPinned] = useState(false);
  const [compFiles, setCompFiles] = useState<{ id: number; name: string; mime: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [savingComp, setSavingComp] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  // Modal editor state
  const [cur, setCur] = useState<Note | null>(null);
  const [paletteId, setPaletteId] = useState<number | null>(null);
  const [aiMenu, setAiMenu] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiVer, setAiVer] = useState(0);

  const load = () => {
    const params = new URLSearchParams({ q, view });
    if (colorFilter) params.set("color", colorFilter);
    api<{ notes: Note[]; tz: number }>(`/api/notes?${params.toString()}`)
      .then((r) => { setList(r.notes); setTz(r.tz); setLoadErr(""); })
      .catch((e) => setLoadErr(e.message));
  };

  // Also on every return to this tab: the bot or another device may have changed something.
  useEffect(() => { if (active) load(); }, [q, view, colorFilter, active]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setCur(null); setPaletteId(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleLayout = () => {
    const next = layout === "grid" ? "list" : "grid";
    setLayout(next);
    try { localStorage.setItem(LAYOUT_KEY, next); } catch {}
  };

  const resetComposer = () => {
    setCompOpen(false);
    setCompKind("text");
    setCompTitle("");
    setCompBody("");
    setCompColor("ivory");
    setCompPinned(false);
    setCompFiles([]);
  };

  const handleCompUpload = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    setUploading(true);
    setErr("");
    try {
      const r = await uploadFile(f);
      setCompFiles((prev) => [...prev, { id: r.id, name: f.name, mime: f.type || "application/octet-stream" }]);
      setCompOpen(true);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setUploading(false);
      (e.target as HTMLInputElement).value = "";
    }
  };

  const submitComposer = async () => {
    if (!compTitle.trim() && !compBody.trim() && !compFiles.length) {
      resetComposer();
      return;
    }
    setSavingComp(true);
    setErr("");
    try {
      await api("/api/notes", {
        method: "POST",
        json: {
          title: compTitle,
          body: compBody,
          kind: compKind,
          color: compColor,
          pinned: compPinned,
          file_ids: compFiles.map((f) => f.id),
        },
      });
      resetComposer();
      if (view !== "active") setView("active");
      else load();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setSavingComp(false);
    }
  };

  const runAiOnModal = async (action: "organize" | "checklist" | "summarize") => {
    if (!cur) return;
    setAiMenu(false);
    setAiBusy(true);
    setErr("");
    try {
      const r = await api<{ title: string; body: string; kind: NoteKind }>("/api/notes/ai", {
        method: "POST",
        json: { title: cur.title, body: cur.body, kind: cur.kind ?? "text", action },
      });
      setCur((prev) => (prev ? { ...prev, title: r.title, body: r.body, kind: r.kind } : null));
      setAiVer((v) => v + 1);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setAiBusy(false);
    }
  };

  const openModal = async (id: number) => {
    if (view === "trash") return;
    setPaletteId(null);
    setAiMenu(false);
    try {
      const r = await api<{ note: Note }>(`/api/notes/${id}`);
      setCur(r.note);
      setAiVer((v) => v + 1);
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const saveModal = async () => {
    if (!cur) return;
    setErr("");
    try {
      await api(`/api/notes/${cur.id}`, {
        method: "PUT",
        json: {
          title: cur.title,
          body: cur.body,
          kind: cur.kind ?? "text",
          color: cur.color ?? "ivory",
          pinned: !!cur.pinned,
          archived: !!cur.archived,
        },
      });
      setCur(null);
      load();
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const patchCard = async (id: number, patch: Record<string, any>) => {
    setErr("");
    try {
      await api(`/api/notes/${id}`, { method: "PUT", json: patch });
      load();
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const toggleCardCheck = async (n: Note, idx: number) => {
    const nextBody = toggleChecklistAt(n.body, idx);
    setList((prev) => prev.map((it) => (it.id === n.id ? { ...it, body: nextBody } : it)));
    await patchCard(n.id, { body: nextBody });
  };

  const removeCard = async (id: number, purge = false) => {
    if (purge && !confirm("Xóa vĩnh viễn ghi chú này? Không thể khôi phục.")) return;
    try {
      await api(`/api/notes/${id}${purge ? "?purge=1" : ""}`, { method: "DELETE" });
      if (cur?.id === id) setCur(null);
      load();
      if (!purge) toast("Đã chuyển vào thùng rác", () => restoreCard(id));
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const restoreCard = async (id: number) => {
    try {
      await api(`/api/notes/${id}/restore`, { method: "POST" });
      load();
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const pinnedList = view === "active" ? list.filter((n) => !!n.pinned) : [];
  const otherList = view === "active" ? list.filter((n) => !n.pinned) : list;

  const renderCard = (n: Note) => {
    const isChecklist = n.kind === "checklist";
    const col = (n.color || "ivory") as NoteColor;
    const isPalOpen = paletteId === n.id;

    return (
      <article
        key={n.id}
        class={`keep-card ${colorClass(col)} ${n.pinned ? "is-pinned" : ""}`}
        onClick={() => openModal(n.id)}
      >
        <CardImages images={n.images} />

        {view !== "trash" && (
          <button
            type="button"
            class={`icon ghost keep-pin-btn ${n.pinned ? "on" : ""}`}
            title={n.pinned ? "Bỏ ghim" : "Ghim lên đầu"}
            aria-label={n.pinned ? "Bỏ ghim" : "Ghim lên đầu"}
            onClick={(e) => { e.stopPropagation(); patchCard(n.id, { pinned: !n.pinned }); }}
          >
            <Icon name="pin" size={16} />
          </button>
        )}

        <div class="keep-card-body">
          {n.title && <h3 class="keep-card-title">{n.title}</h3>}
          {isChecklist ? (
            <CardChecklist
              body={n.body}
              onToggle={view === "trash" ? undefined : (idx) => toggleCardCheck(n, idx)}
            />
          ) : (
            n.body && (
              <p class="keep-card-text">
                {n.body.length > 260 ? n.body.slice(0, 260) + "…" : n.body}
              </p>
            )
          )}
        </div>

        <div class="keep-card-foot" onClick={(e) => e.stopPropagation()}>
          <span class="keep-card-meta">
            {fmtTs(n.updated_ts, tz)}
            {n.files ? <> · <Icon name="clip" size={12} /> {n.files}</> : null}
          </span>
          <div class="keep-card-tools">
            {view === "trash" ? (
              <>
                <button type="button" class="icon ghost" title="Khôi phục" onClick={() => restoreCard(n.id)}>
                  <Icon name="reset" size={15} />
                </button>
                <button type="button" class="icon ghost danger" title="Xóa vĩnh viễn" onClick={() => removeCard(n.id, true)}>
                  <Icon name="trash" size={15} />
                </button>
              </>
            ) : (
              <>
                <div class="keep-pop-wrap">
                  <button
                    type="button"
                    class="icon ghost"
                    title="Đổi màu giấy"
                    onClick={() => setPaletteId(isPalOpen ? null : n.id)}
                  >
                    <Icon name="palette" size={15} />
                  </button>
                  {isPalOpen && (
                    <div class="keep-pop">
                      <ColorPicker value={col} onChange={(c) => { setPaletteId(null); patchCard(n.id, { color: c }); }} />
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  class="icon ghost"
                  title={view === "archive" ? "Bỏ lưu trữ" : "Lưu trữ"}
                  onClick={() => patchCard(n.id, { archived: view !== "archive" })}
                >
                  <Icon name="archive" size={15} />
                </button>
                <button
                  type="button"
                  class="icon ghost danger"
                  title="Chuyển vào thùng rác"
                  onClick={() => removeCard(n.id)}
                >
                  <Icon name="trash" size={15} />
                </button>
              </>
            )}
          </div>
        </div>
      </article>
    );
  };

  return (
    <div class="keep-ws">
      {/* Thanh điều hướng & tìm kiếm kiểu Keep */}
      <div class="keep-topbar">
        <div class="keep-nav">
          <button type="button" class={view === "active" ? "on" : ""} onClick={() => setView("active")}>
            <Icon name="note" size={16} /> Ghi chú
          </button>
          <button type="button" onClick={() => onGo("todos")}>
            <Icon name="bell" size={16} /> Lời nhắc
          </button>
          <button type="button" class={view === "archive" ? "on" : ""} onClick={() => setView("archive")}>
            <Icon name="archive" size={16} /> Lưu trữ
          </button>
          <button type="button" class={view === "trash" ? "on" : ""} onClick={() => setView("trash")}>
            <Icon name="trash" size={16} /> Thùng rác
          </button>
        </div>

        <div class="keep-controls">
          <div class="field-icon keep-search">
            <Icon name="search" size={16} />
            <input placeholder="Tìm ghi chú…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </div>
          <div class="keep-filter-colors" title="Lọc theo màu giấy">
            {KEEP_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                class={`keep-dot sm ${colorFilter === c.id ? "on" : ""}`}
                style={`background:${c.swatch}`}
                title={`Lọc màu: ${c.label}`}
                onClick={() => setColorFilter(colorFilter === c.id ? "" : c.id)}
              />
            ))}
          </div>
          <button
            type="button"
            class="icon"
            title={layout === "grid" ? "Chuyển sang danh sách" : "Chuyển sang lưới"}
            onClick={toggleLayout}
          >
            <Icon name={layout === "grid" ? "list" : "grid"} size={18} />
          </button>
        </div>
      </div>

      {err && <div class="err">{err}</div>}
      {loadErr && <LoadError text={loadErr} onRetry={load} />}

      {/* Ô tạo nhanh kiểu Google Keep */}
      {view === "active" && (
        <div class="keep-composer-wrap">
          <input ref={imgInputRef} type="file" accept="image/*" hidden onChange={handleCompUpload} />
          {!compOpen ? (
            <div class="keep-composer-bar" onClick={() => { setCompKind("text"); setCompOpen(true); }}>
              <span class="keep-composer-ph">Ghi chú…</span>
              <div class="keep-composer-quick" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  class="icon ghost"
                  title="Danh sách kiểm mới"
                  onClick={() => { setCompKind("checklist"); setCompOpen(true); }}
                >
                  <Icon name="checklist" size={19} />
                </button>
                <button
                  type="button"
                  class="icon ghost"
                  title="Ghi chú kèm ảnh"
                  onClick={() => imgInputRef.current?.click()}
                >
                  <Icon name="image" size={19} />
                </button>
                <button
                  type="button"
                  class="icon ghost"
                  title="Tạo lời nhắc"
                  onClick={() => onGo("todos")}
                >
                  <Icon name="bell" size={19} />
                </button>
              </div>
            </div>
          ) : (
            <div class={`keep-composer-open ${colorClass(compColor)}`}>
              {compFiles.filter((f) => f.mime.startsWith("image/")).length > 0 && (
                <CardImages images={compFiles.filter((f) => f.mime.startsWith("image/")).map((f) => ({ id: f.id, name: f.name }))} />
              )}
              <div class="keep-comp-inner">
                <div class="row" style="gap:8px;align-items:center">
                  <input
                    class="keep-title-input"
                    placeholder="Tiêu đề"
                    value={compTitle}
                    onInput={(e) => setCompTitle((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class={`icon ghost keep-pin-inline ${compPinned ? "on" : ""}`}
                    title={compPinned ? "Bỏ ghim" : "Ghim ghi chú"}
                    onClick={() => setCompPinned(!compPinned)}
                  >
                    <Icon name="pin" size={18} />
                  </button>
                </div>

                {compKind === "checklist" ? (
                  <ChecklistEditor body={compBody} onChange={setCompBody} />
                ) : (
                  <textarea
                    class="keep-body-input"
                    autoFocus
                    placeholder="Viết ghi chú…"
                    value={compBody}
                    onInput={(e) => setCompBody((e.target as HTMLTextAreaElement).value)}
                  />
                )}

                {compFiles.filter((f) => !f.mime.startsWith("image/")).length > 0 && (
                  <div class="chips" style="margin-top:6px">
                    {compFiles.filter((f) => !f.mime.startsWith("image/")).map((f) => (
                      <span key={f.id} class="tag"><Icon name="clip" size={12} /> {f.name}</span>
                    ))}
                  </div>
                )}

                <div class="keep-comp-foot">
                  <div class="row" style="gap:6px;align-items:center">
                    <ColorPicker value={compColor} onChange={setCompColor} />
                    <button
                      type="button"
                      class="icon ghost"
                      title="Đính kèm ảnh"
                      disabled={uploading}
                      onClick={() => imgInputRef.current?.click()}
                    >
                      <Icon name="image" size={17} />
                    </button>
                    <button
                      type="button"
                      class={`icon ghost ${compKind === "checklist" ? "on-accent" : ""}`}
                      title={compKind === "checklist" ? "Chuyển về văn bản" : "Chuyển sang danh sách kiểm"}
                      onClick={() => {
                        if (compKind === "text") { setCompBody(textToChecklist(compBody)); setCompKind("checklist"); }
                        else { setCompBody(checklistToText(compBody)); setCompKind("text"); }
                      }}
                    >
                      <Icon name="checklist" size={17} />
                    </button>
                  </div>
                  <div class="row" style="gap:8px">
                    <button type="button" class="ghost" onClick={resetComposer}>Hủy</button>
                    <button type="button" class="primary" disabled={savingComp || uploading} onClick={submitComposer}>
                      {uploading ? "Đang tải ảnh…" : savingComp ? "Đang lưu…" : "Lưu"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {view === "trash" && list.length > 0 && (
        <p class="muted" style="text-align:center;margin:0 0 14px;font-size:13.5px">
          Các ghi chú trong thùng rác có thể khôi phục hoặc xóa vĩnh viễn.
        </p>
      )}

      {/* Danh sách thẻ ghi chú */}
      {!list.length ? (
        <div class="keep-empty">
          <Icon name={view === "trash" ? "trash" : view === "archive" ? "archive" : "note"} size={40} />
          <div style="font-size:18px;font-weight:700">
            {q || colorFilter
              ? "Không tìm thấy ghi chú nào khớp bộ lọc"
              : view === "archive"
              ? "Chưa có ghi chú lưu trữ"
              : view === "trash"
              ? "Thùng rác đang trống"
              : "Chưa có ghi chú nào"}
          </div>
          {view === "active" && !q && !colorFilter && (
            <div class="muted">Bấm vào ô “Ghi chú…” ở trên để thêm mới.</div>
          )}
        </div>
      ) : (
        <>
          {pinnedList.length > 0 && (
            <section class="keep-section">
              <div class="keep-section-lbl">Đã ghim</div>
              <div class={`keep-grid ${layout === "list" ? "is-list" : ""}`}>
                {pinnedList.map(renderCard)}
              </div>
            </section>
          )}
          {otherList.length > 0 && (
            <section class="keep-section">
              {pinnedList.length > 0 && <div class="keep-section-lbl">Khác</div>}
              <div class={`keep-grid ${layout === "list" ? "is-list" : ""}`}>
                {otherList.map(renderCard)}
              </div>
            </section>
          )}
        </>
      )}

      {/* Hộp thoại chỉnh sửa nổi (Modal) */}
      {cur && (
        <div class="keep-modal-bg" onClick={saveModal}>
          <div class={`keep-modal ${colorClass(cur.color)}`} onClick={(e) => e.stopPropagation()}>
            <div class="keep-modal-head">
              <input
                class="keep-title-input"
                placeholder="Tiêu đề"
                value={cur.title}
                onInput={(e) => setCur({ ...cur, title: (e.target as HTMLInputElement).value })}
              />
              <button
                type="button"
                class={`icon ghost keep-pin-inline ${cur.pinned ? "on" : ""}`}
                title={cur.pinned ? "Bỏ ghim" : "Ghim ghi chú"}
                onClick={() => setCur({ ...cur, pinned: cur.pinned ? 0 : 1 })}
              >
                <Icon name="pin" size={18} />
              </button>
            </div>

            <div class="keep-modal-body">
              {cur.kind === "checklist" ? (
                <ChecklistEditor key={`${cur.id}-${aiVer}`} body={cur.body} onChange={(b) => setCur({ ...cur, body: b })} />
              ) : (
                <textarea
                  class="keep-body-input modal-area"
                  placeholder="Viết nội dung ghi chú…"
                  value={cur.body}
                  onInput={(e) => setCur({ ...cur, body: (e.target as HTMLTextAreaElement).value })}
                />
              )}

              <div style="margin-top:12px">
                <Attachments kind="notes" id={cur.id} items={cur.attachments ?? []} onChange={() => openModal(cur.id)} />
              </div>
            </div>

            <div class="keep-modal-foot">
              <div class="row" style="gap:6px;align-items:center">
                <ColorPicker value={(cur.color || "ivory") as NoteColor} onChange={(c) => setCur({ ...cur, color: c })} />
                <div class="keep-pop-wrap">
                  <button
                    type="button"
                    class={`icon ghost ${aiMenu ? "on-accent" : ""}`}
                    title="AI xử lý ghi chú"
                    disabled={aiBusy}
                    onClick={() => setAiMenu(!aiMenu)}
                  >
                    <Icon name="sparkle" size={17} />
                  </button>
                  {aiMenu && (
                    <div class="keep-pop keep-ai-menu">
                      <button type="button" onClick={() => runAiOnModal("organize")}>
                        <Icon name="sparkle" size={15} /> Sắp xếp gọn
                      </button>
                      <button type="button" onClick={() => runAiOnModal("checklist")}>
                        <Icon name="checklist" size={15} /> Chuyển thành Checklist
                      </button>
                      <button type="button" onClick={() => runAiOnModal("summarize")}>
                        <Icon name="note" size={15} /> Tóm tắt ngắn
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  class={`icon ghost ${cur.kind === "checklist" ? "on-accent" : ""}`}
                  title={cur.kind === "checklist" ? "Chuyển về văn bản" : "Chuyển sang danh sách kiểm"}
                  onClick={() => {
                    if (cur.kind === "checklist") setCur({ ...cur, kind: "text", body: checklistToText(cur.body) });
                    else setCur({ ...cur, kind: "checklist", body: textToChecklist(cur.body) });
                    setAiVer((v) => v + 1);
                  }}
                >
                  <Icon name="checklist" size={17} />
                </button>
                <button
                  type="button"
                  class="icon ghost"
                  title={cur.archived ? "Bỏ lưu trữ" : "Lưu trữ"}
                  onClick={() => setCur({ ...cur, archived: cur.archived ? 0 : 1 })}
                >
                  <Icon name="archive" size={17} />
                </button>
                <button
                  type="button"
                  class="icon ghost danger"
                  title="Chuyển vào thùng rác"
                  onClick={() => removeCard(cur.id)}
                >
                  <Icon name="trash" size={17} />
                </button>
              </div>
              <div class="row" style="gap:8px">
                {aiBusy && <span class="muted" style="font-size:13px">AI đang xử lý…</span>}
                <button type="button" class="ghost" onClick={() => setCur(null)}>Đóng</button>
                <button type="button" class="primary" disabled={aiBusy} onClick={saveModal}>
                  <Icon name="check" size={15} /> Lưu
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
