import { useEffect, useRef, useState } from "preact/hooks";
import { api, fmtTs, inputToTs, tsToInput, uploadFile } from "../api";
import { Icon } from "../Icon";
import { LoadError, toast } from "../toast";
import { Att, Attachments } from "./Attachments";
import { CardImages, colorClass, ColorPicker, ImageThumb, KEEP_COLORS, NoteColor } from "./KeepToolbar";

type Todo = {
  id: number;
  title: string;
  body: string;
  color?: NoteColor;
  pinned?: number;
  archived?: number;
  due_ts: number | null;
  remind_ts: number | null;
  done: number;
  repeat?: string;
  all_day?: number;
  priority?: number;
  files?: number;
  images?: ImageThumb[];
  attachments?: Att[];
};

type Edit = {
  id: number;
  title: string;
  body: string;
  color: NoteColor;
  pinned: boolean;
  archived: boolean;
  due: string;
  repeat: string;
  all_day: boolean;
  priority: number;
  attachments: Att[];
};

const REPEATS: [string, string][] = [["none", "Không lặp"], ["daily", "Hằng ngày"], ["weekdays", "Thứ 2 – Thứ 6"]];
const SUB_FILTERS: [string, string][] = [["open", "Đang mở"], ["today", "Hôm nay"], ["done", "Đã xong"], ["all", "Tất cả"]];

const LAYOUT_KEY = "reze_keep_layout";
const readLayout = (): "grid" | "list" => {
  try { return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid"; } catch { return "grid"; }
};

export function Todos({ active = true, onGo }: { active?: boolean; onGo: (tab: string) => void }) {
  const [list, setList] = useState<Todo[]>([]);
  const [filter, setFilter] = useState("open");
  const [q, setQ] = useState("");
  const [colorFilter, setColorFilter] = useState<NoteColor>("");
  const [layout, setLayout] = useState<"grid" | "list">(readLayout);
  const [tz, setTz] = useState(7);
  const [ed, setEd] = useState<Edit | null>(null);
  const [paletteId, setPaletteId] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const [loadErr, setLoadErr] = useState("");

  // Quick reminder composer
  const [compOpen, setCompOpen] = useState(false);
  const [compTitle, setCompTitle] = useState("");
  const [compBody, setCompBody] = useState("");
  const [compDue, setCompDue] = useState("");
  const [compRepeat, setCompRepeat] = useState("none");
  const [compAllDay, setCompAllDay] = useState(false);
  const [compColor, setCompColor] = useState<NoteColor>("ivory");
  const [compPinned, setCompPinned] = useState(false);
  const [compPriority, setCompPriority] = useState(0);
  const [compFiles, setCompFiles] = useState<{ id: number; name: string; mime: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [savingComp, setSavingComp] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);

  const load = () => {
    const params = new URLSearchParams({ filter, q });
    if (colorFilter) params.set("color", colorFilter);
    api<{ todos: Todo[]; tz: number }>(`/api/todos?${params.toString()}`)
      .then((r) => { setList(r.todos); setTz(r.tz); setLoadErr(""); })
      .catch((e) => setLoadErr(e.message));
  };

  useEffect(() => { if (active) load(); }, [filter, q, colorFilter, active]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setEd(null); setPaletteId(null); } };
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
    setCompTitle("");
    setCompBody("");
    setCompDue("");
    setCompRepeat("none");
    setCompAllDay(false);
    setCompColor("ivory");
    setCompPinned(false);
    setCompPriority(0);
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
    if (!compTitle.trim()) { resetComposer(); return; }
    setSavingComp(true);
    setErr("");
    try {
      await api("/api/todos", {
        method: "POST",
        json: {
          title: compTitle,
          body: compBody,
          color: compColor,
          pinned: compPinned,
          priority: compPriority,
          due_ts: inputToTs(compDue, tz),
          repeat: compRepeat,
          all_day: compAllDay,
          file_ids: compFiles.map((f) => f.id),
        },
      });
      resetComposer();
      if (filter === "archive" || filter === "trash") setFilter("open");
      else load();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setSavingComp(false);
    }
  };

  const openModal = async (id: number) => {
    if (filter === "trash") return;
    setPaletteId(null);
    try {
      const t = (await api<{ todo: Todo & { attachments: Att[] } }>(`/api/todos/${id}`)).todo;
      setEd({
        id,
        title: t.title,
        body: t.body,
        color: (t.color || "ivory") as NoteColor,
        pinned: !!t.pinned,
        archived: !!t.archived,
        due: tsToInput(t.due_ts, tz),
        repeat: t.repeat ?? "none",
        all_day: !!t.all_day,
        priority: t.priority === 1 ? 1 : 0,
        attachments: t.attachments,
      });
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  const saveModal = async () => {
    if (!ed || !ed.title.trim()) return;
    setErr("");
    const payload = {
      title: ed.title,
      body: ed.body,
      color: ed.color,
      pinned: ed.pinned,
      archived: ed.archived,
      due_ts: inputToTs(ed.due, tz),
      repeat: ed.repeat,
      all_day: ed.all_day,
      priority: ed.priority,
    };
    try {
      await api(`/api/todos/${ed.id}`, { method: "PUT", json: payload });
      setEd(null);
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const patchTodo = async (id: number, patch: Record<string, any>) => {
    setErr("");
    try {
      await api(`/api/todos/${id}`, { method: "PUT", json: patch });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const removeTodo = async (id: number, purge = false) => {
    if (purge && !confirm("Xóa vĩnh viễn lời nhắc này? Không thể khôi phục.")) return;
    try {
      await api(`/api/todos/${id}${purge ? "?purge=1" : ""}`, { method: "DELETE" });
      if (ed?.id === id) setEd(null);
      load();
      if (!purge) toast("Đã chuyển vào thùng rác", () => restore(id));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const restore = async (id: number) => {
    try {
      await api(`/api/todos/${id}/restore`, { method: "POST" });
      load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const now = Date.now() / 1000;
  const isSpecial = filter === "archive" || filter === "trash";
  const pinnedList = !isSpecial ? list.filter((t) => !!t.pinned) : [];
  const otherList = !isSpecial ? list.filter((t) => !t.pinned) : list;

  const renderCard = (t: Todo) => {
    const late = !t.done && t.due_ts != null && t.due_ts < now;
    const col = (t.color || "ivory") as NoteColor;
    const isPalOpen = paletteId === t.id;

    return (
      <article
        key={t.id}
        class={`keep-card ${colorClass(col)} ${t.pinned ? "is-pinned" : ""} ${t.done ? "is-done" : ""}`}
        onClick={() => openModal(t.id)}
      >
        <CardImages images={t.images} />

        {filter !== "trash" && (
          <button
            type="button"
            class={`icon ghost keep-pin-btn ${t.pinned ? "on" : ""}`}
            title={t.pinned ? "Bỏ ghim" : "Ghim lên đầu"}
            onClick={(e) => { e.stopPropagation(); patchTodo(t.id, { pinned: !t.pinned }); }}
          >
            <Icon name="pin" size={16} />
          </button>
        )}

        <div class="keep-card-body">
          <div class="keep-todo-head">
            <input
              type="checkbox"
              checked={!!t.done}
              disabled={filter === "trash"}
              aria-label="Hoàn thành"
              onClick={(e) => e.stopPropagation()}
              onChange={() => patchTodo(t.id, { done: !t.done })}
            />
            <h3 class={`keep-card-title ${t.done ? "line-through" : ""}`} style="margin:0">{t.title}</h3>
          </div>

          {t.body && (
            <p class="keep-card-text" style="margin-top:8px">
              {t.body.length > 180 ? t.body.slice(0, 180) + "…" : t.body}
            </p>
          )}

          {(t.due_ts || (t.repeat && t.repeat !== "none")) && (
            <div class="row" style="gap:6px;margin-top:10px">
              {t.priority === 1 && <span class="tag urgent">Gấp</span>}
              {t.due_ts && (
                <span class={`tag ${late ? "bad" : ""}`}>
                  <Icon name="clock" size={12} /> {fmtTs(t.due_ts, tz)}{late ? " · quá hạn" : ""}
                </span>
              )}
              {t.repeat && t.repeat !== "none" && (
                <span class="tag">
                  <Icon name="repeat" size={12} /> {t.repeat === "daily" ? "Hằng ngày" : t.repeat === "weekdays" ? "T2–T6" : "Hằng tuần"}
                </span>
              )}
            </div>
          )}
        </div>

        <div class="keep-card-foot" onClick={(e) => e.stopPropagation()}>
          <span class="keep-card-meta">
            {t.done ? "Đã xong" : "Lời nhắc"}
            {t.files ? <> · <Icon name="clip" size={12} /> {t.files}</> : null}
          </span>
          <div class="keep-card-tools">
            {filter === "trash" ? (
              <>
                <button type="button" class="icon ghost" title="Khôi phục" onClick={() => restore(t.id)}>
                  <Icon name="reset" size={15} />
                </button>
                <button type="button" class="icon ghost danger" title="Xóa vĩnh viễn" onClick={() => removeTodo(t.id, true)}>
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
                    onClick={() => setPaletteId(isPalOpen ? null : t.id)}
                  >
                    <Icon name="palette" size={15} />
                  </button>
                  {isPalOpen && (
                    <div class="keep-pop">
                      <ColorPicker value={col} onChange={(c) => { setPaletteId(null); patchTodo(t.id, { color: c }); }} />
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  class="icon ghost"
                  title={filter === "archive" ? "Bỏ lưu trữ" : "Lưu trữ"}
                  onClick={() => patchTodo(t.id, { archived: filter !== "archive" })}
                >
                  <Icon name="archive" size={15} />
                </button>
                <button
                  type="button"
                  class="icon ghost danger"
                  title="Chuyển vào thùng rác"
                  onClick={() => removeTodo(t.id)}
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
      {/* Thanh điều hướng & tìm kiếm đồng bộ với Ghi chú */}
      <div class="keep-topbar">
        <div class="keep-nav">
          <button type="button" onClick={() => onGo("notes")}>
            <Icon name="note" size={16} /> Ghi chú
          </button>
          <button type="button" class={!isSpecial ? "on" : ""} onClick={() => setFilter("open")}>
            <Icon name="bell" size={16} /> Lời nhắc
          </button>
          <button type="button" class={filter === "archive" ? "on" : ""} onClick={() => setFilter("archive")}>
            <Icon name="archive" size={16} /> Lưu trữ
          </button>
          <button type="button" class={filter === "trash" ? "on" : ""} onClick={() => setFilter("trash")}>
            <Icon name="trash" size={16} /> Thùng rác
          </button>
        </div>

        <div class="keep-controls">
          <div class="field-icon keep-search">
            <Icon name="search" size={16} />
            <input placeholder="Tìm lời nhắc…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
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

      {/* Bộ lọc phụ cho Lời nhắc */}
      {!isSpecial && (
        <div class="keep-subfilters">
          {SUB_FILTERS.map(([k, l]) => (
            <button key={k} type="button" class={`chip ${filter === k ? "on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      )}

      {err && <div class="err">{err}</div>}
      {loadErr && <LoadError text={loadErr} onRetry={load} />}

      {/* Ô tạo nhanh Lời nhắc kiểu Keep */}
      {!isSpecial && (
        <div class="keep-composer-wrap">
          <input ref={imgInputRef} type="file" accept="image/*" hidden onChange={handleCompUpload} />
          {!compOpen ? (
            <div class="keep-composer-bar" onClick={() => setCompOpen(true)}>
              <span class="keep-composer-ph">Thêm lời nhắc mới…</span>
              <div class="keep-composer-quick" onClick={(e) => e.stopPropagation()}>
                <button type="button" class="icon ghost" title="Thêm kèm ảnh" onClick={() => imgInputRef.current?.click()}>
                  <Icon name="image" size={19} />
                </button>
                <button type="button" class="icon ghost" title="Tạo ghi chú" onClick={() => onGo("notes")}>
                  <Icon name="note" size={19} />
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
                    autoFocus
                    placeholder="Nội dung cần nhắc…"
                    value={compTitle}
                    onInput={(e) => setCompTitle((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class={`icon ghost keep-pin-inline ${compPinned ? "on" : ""}`}
                    title={compPinned ? "Bỏ ghim" : "Ghim lời nhắc"}
                    onClick={() => setCompPinned(!compPinned)}
                  >
                    <Icon name="pin" size={18} />
                  </button>
                </div>

                <textarea
                  class="keep-body-input"
                  style="min-height:60px"
                  placeholder="Ghi chú thêm (không bắt buộc)…"
                  value={compBody}
                  onInput={(e) => setCompBody((e.target as HTMLTextAreaElement).value)}
                />

                <div class="keep-remind-row">
                  <div class="grow">
                    <label style="margin:0 0 4px">Giờ nhắc (gửi qua Telegram)</label>
                    <input type="datetime-local" value={compDue} onInput={(e) => setCompDue((e.target as HTMLInputElement).value)} />
                  </div>
                  <div style="min-width:150px">
                    <label style="margin:0 0 4px">Lặp lại</label>
                    <select value={compRepeat} onChange={(e) => setCompRepeat((e.target as HTMLSelectElement).value)}>
                      {REPEATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </div>
                  <label class="toggle" style="margin:18px 0 0">
                    <input type="checkbox" checked={compAllDay} onChange={(e) => setCompAllDay((e.target as HTMLInputElement).checked)} /> Cả ngày
                  </label>
                  <div style="min-width:120px">
                    <label style="margin:0 0 4px">Ưu tiên</label>
                    <select value={String(compPriority)} onChange={(e) => setCompPriority(Number((e.target as HTMLSelectElement).value))}>
                      <option value="0">Thường</option>
                      <option value="1">Gấp</option>
                    </select>
                  </div>
                </div>

                <div class="keep-comp-foot">
                  <div class="row" style="gap:6px;align-items:center">
                    <ColorPicker value={compColor} onChange={setCompColor} />
                    <button type="button" class="icon ghost" title="Đính kèm ảnh" disabled={uploading} onClick={() => imgInputRef.current?.click()}>
                      <Icon name="image" size={17} />
                    </button>
                  </div>
                  <div class="row" style="gap:8px">
                    <button type="button" class="ghost" onClick={resetComposer}>Hủy</button>
                    <button type="button" class="primary" disabled={!compTitle.trim() || savingComp || uploading} onClick={submitComposer}>
                      {uploading ? "Đang tải ảnh…" : savingComp ? "Đang lưu…" : "Lưu lời nhắc"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Danh sách thẻ Lời nhắc */}
      {!list.length ? (
        <div class="keep-empty">
          <Icon name={filter === "trash" ? "trash" : filter === "archive" ? "archive" : "bell"} size={40} />
          <div style="font-size:18px;font-weight:700">
            {q || colorFilter
              ? "Không tìm thấy lời nhắc nào khớp bộ lọc"
              : filter === "archive"
              ? "Chưa có lời nhắc lưu trữ"
              : filter === "trash"
              ? "Thùng rác đang trống"
              : "Không có lời nhắc nào"}
          </div>
          {!isSpecial && !q && !colorFilter && (
            <div class="muted">Thêm lời nhắc ở ô phía trên.</div>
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
      {ed && (
        <div class="keep-modal-bg" onClick={saveModal}>
          <div class={`keep-modal ${colorClass(ed.color)}`} onClick={(e) => e.stopPropagation()}>
            <div class="keep-modal-head">
              <input
                class="keep-title-input"
                placeholder="Nội dung cần nhắc…"
                value={ed.title}
                onInput={(e) => setEd({ ...ed, title: (e.target as HTMLInputElement).value })}
              />
              <button
                type="button"
                class={`icon ghost keep-pin-inline ${ed.pinned ? "on" : ""}`}
                title={ed.pinned ? "Bỏ ghim" : "Ghim lời nhắc"}
                onClick={() => setEd({ ...ed, pinned: !ed.pinned })}
              >
                <Icon name="pin" size={18} />
              </button>
            </div>

            <div class="keep-modal-body">
              <textarea
                class="keep-body-input modal-area"
                style="min-height:90px"
                placeholder="Ghi chú thêm…"
                value={ed.body}
                onInput={(e) => setEd({ ...ed, body: (e.target as HTMLTextAreaElement).value })}
              />

              <div class="keep-remind-row" style="margin-top:10px">
                <div class="grow">
                  <label style="margin:0 0 4px">Giờ nhắc (gửi qua Telegram)</label>
                  <input type="datetime-local" value={ed.due} onInput={(e) => setEd({ ...ed, due: (e.target as HTMLInputElement).value })} />
                </div>
                <div style="min-width:150px">
                  <label style="margin:0 0 4px">Lặp lại</label>
                  <select value={ed.repeat} onChange={(e) => setEd({ ...ed, repeat: (e.target as HTMLSelectElement).value })}>
                    {REPEATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    {ed.repeat.startsWith("weekly") && <option value={ed.repeat}>Hằng tuần</option>}
                  </select>
                </div>
                <label class="toggle" style="margin:18px 0 0">
                  <input type="checkbox" checked={ed.all_day} onChange={(e) => setEd({ ...ed, all_day: (e.target as HTMLInputElement).checked })} /> Cả ngày
                </label>
                <div style="min-width:120px">
                  <label style="margin:0 0 4px">Ưu tiên</label>
                  <select value={String(ed.priority)} onChange={(e) => setEd({ ...ed, priority: Number((e.target as HTMLSelectElement).value) })}>
                    <option value="0">Thường</option>
                    <option value="1">Gấp</option>
                  </select>
                </div>
              </div>

              <div style="margin-top:12px">
                <Attachments kind="todos" id={ed.id} items={ed.attachments} onChange={() => openModal(ed.id)} />
              </div>
            </div>

            <div class="keep-modal-foot">
              <div class="row" style="gap:6px;align-items:center">
                <ColorPicker value={ed.color} onChange={(c) => setEd({ ...ed, color: c })} />
                <button
                  type="button"
                  class="icon ghost"
                  title={ed.archived ? "Bỏ lưu trữ" : "Lưu trữ"}
                  onClick={() => setEd({ ...ed, archived: !ed.archived })}
                >
                  <Icon name="archive" size={17} />
                </button>
                <button
                  type="button"
                  class="icon ghost danger"
                  title="Chuyển vào thùng rác"
                  onClick={() => removeTodo(ed.id)}
                >
                  <Icon name="trash" size={17} />
                </button>
              </div>
              <div class="row" style="gap:8px">
                <button type="button" class="ghost" onClick={() => setEd(null)}>Đóng</button>
                <button type="button" class="primary" disabled={!ed.title.trim()} onClick={saveModal}>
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
