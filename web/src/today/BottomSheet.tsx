import { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";

export function BottomSheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div class="sheet-bg" onClick={onClose} role="presentation">
      <div class="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div class="sheet-handle" />
        <div class="row" style="margin-bottom:8px">
          <h3 style="margin:0;flex:1;font-size:16px;text-transform:none;letter-spacing:0;color:var(--fg)">{title}</h3>
          <button type="button" class="icon ghost" onClick={onClose} aria-label="Đóng">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
