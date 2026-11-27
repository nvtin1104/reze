import { useEffect, useRef, useState } from "preact/hooks";
import { fileUrl } from "../api";
import { CheckItem, parseChecklist, serializeChecklist } from "../checklist";
import { Icon } from "../Icon";

export type NoteColor = "" | "ivory" | "mint" | "yellow" | "sage" | "peach";
export type ImageThumb = { id: number; name: string };

export const KEEP_COLORS: { id: NoteColor; label: string; swatch: string }[] = [
  { id: "ivory", label: "Giấy kem", swatch: "var(--card)" },
  { id: "mint", label: "Lá trà", swatch: "var(--note-mint)" },
  { id: "yellow", label: "Vàng nắng", swatch: "var(--note-yellow)" },
  { id: "sage", label: "Xanh xô thơm", swatch: "var(--note-sage)" },
  { id: "peach", label: "Cam đào", swatch: "var(--note-peach)" },
];

export const colorClass = (c?: string) => (c && c !== "ivory" ? `note-${c}` : "note-ivory");

/** Compact stationery color dot picker. */
export function ColorPicker({ value, onChange }: { value: NoteColor; onChange: (c: NoteColor) => void }) {
  const cur = value || "ivory";
  return (
    <div class="keep-colors" onClick={(e) => e.stopPropagation()}>
      {KEEP_COLORS.map((c) => (
        <button
          key={c.id}
          type="button"
          class={`keep-dot ${cur === c.id ? "on" : ""}`}
          style={`background:${c.swatch}`}
          title={c.label}
          aria-label={c.label}
          onClick={() => onChange(c.id)}
        />
      ))}
    </div>
  );
}

/** Authenticated image thumbnail that cleans up its object URL on unmount. */
function KeepImg({ id, name }: ImageThumb) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let url = "";
    fileUrl(id).then((u) => { url = u; setSrc(u); }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return src ? <img src={src} alt={name} loading="lazy" /> : <div class="keep-img-ph" />;
}

/** Google Keep-style image header mosaic on cards (1 full-width or 2-column grid). */
export function CardImages({ images }: { images?: ImageThumb[] }) {
  if (!images || !images.length) return null;
  const shown = images.slice(0, 4);
  return (
    <div class={`keep-card-imgs count-${Math.min(shown.length, 4)}`}>
      {shown.map((im) => <KeepImg key={im.id} id={im.id} name={im.name} />)}
    </div>
  );
}

/** Interactive checklist preview rendered directly on a Keep card. */
export function CardChecklist({
  body,
  maxVisible = 6,
  onToggle,
}: {
  body: string;
  maxVisible?: number;
  onToggle?: (idx: number) => void;
}) {
  const items = parseChecklist(body).map((it, idx) => ({ ...it, idx }));
  if (!items.length) return <p class="muted" style="margin:0;font-size:13.5px">Danh sách trống</p>;
  const open = items.filter((i) => !i.done);
  const done = items.filter((i) => i.done);
  const visibleOpen = open.slice(0, maxVisible);
  const hiddenOpen = open.length - visibleOpen.length;

  return (
    <div class="keep-chk-preview">
      {visibleOpen.map((it) => (
        <label key={it.idx} class="keep-chk-row" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={false}
            disabled={!onToggle}
            onChange={() => onToggle?.(it.idx)}
          />
          <span>{it.text}</span>
        </label>
      ))}
      {hiddenOpen > 0 && <div class="muted" style="font-size:12.5px;margin-top:2px">+ {hiddenOpen} mục nữa…</div>}
      {done.length > 0 && (
        <div class="keep-chk-done-count">
          <Icon name="check" size={12} /> {done.length} mục đã xong
        </div>
      )}
    </div>
  );
}

/** Interactive checklist editor for composer & modal (Enter adds row, completed items grouped below). */
export function ChecklistEditor({ body, onChange }: { body: string; onChange: (nextBody: string) => void }) {
  const [items, setItems] = useState<CheckItem[]>(() => {
    const parsed = parseChecklist(body);
    return parsed.length ? parsed : [{ text: "", done: false }];
  });
  const [draft, setDraft] = useState("");
  const addRef = useRef<HTMLInputElement>(null);

  const commit = (next: CheckItem[]) => {
    setItems(next);
    onChange(serializeChecklist(next));
  };

  const updateAt = (idx: number, patch: Partial<CheckItem>) => {
    const next = items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    commit(next);
  };

  const removeAt = (idx: number) => {
    commit(items.filter((_, i) => i !== idx));
  };

  const addDraft = () => {
    const t = draft.trim();
    if (!t) return;
    commit([...items.filter((i) => i.text.trim()), { text: t, done: false }]);
    setDraft("");
    addRef.current?.focus();
  };

  const open = items.map((it, idx) => ({ ...it, idx })).filter((i) => !i.done);
  const done = items.map((it, idx) => ({ ...it, idx })).filter((i) => i.done);

  return (
    <div class="keep-chk-editor">
      {open.map((it) => (
        <div key={it.idx} class="keep-chk-edit-row">
          <input type="checkbox" checked={false} onChange={() => updateAt(it.idx, { done: true })} />
          <input
            type="text"
            class="keep-chk-input"
            value={it.text}
            placeholder="Mục danh sách…"
            onInput={(e) => updateAt(it.idx, { text: (e.target as HTMLInputElement).value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); addRef.current?.focus(); }
            }}
          />
          <button type="button" class="icon ghost" title="Xóa dòng" onClick={() => removeAt(it.idx)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}

      <div class="keep-chk-edit-row keep-chk-add">
        <Icon name="plus" size={16} />
        <input
          ref={addRef}
          type="text"
          class="keep-chk-input"
          value={draft}
          placeholder="Thêm mục mới (nhấn Enter)…"
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); addDraft(); }
          }}
          onBlur={addDraft}
        />
      </div>

      {done.length > 0 && (
        <div class="keep-chk-done-group">
          <div class="muted" style="font-size:12.5px;margin-bottom:6px">Đã hoàn thành ({done.length})</div>
          {done.map((it) => (
            <div key={it.idx} class="keep-chk-edit-row done">
              <input type="checkbox" checked onChange={() => updateAt(it.idx, { done: false })} />
              <input
                type="text"
                class="keep-chk-input"
                value={it.text}
                onInput={(e) => updateAt(it.idx, { text: (e.target as HTMLInputElement).value })}
              />
              <button type="button" class="icon ghost" title="Xóa dòng" onClick={() => removeAt(it.idx)}>
                <Icon name="x" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
