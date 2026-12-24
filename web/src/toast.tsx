import { useEffect, useState } from "preact/hooks";

type Toast = { id: number; text: string; undo?: () => Promise<unknown> };
let show: (t: Toast) => void = () => {};
let seq = 0;

/** A short note at the bottom of the screen; with `undo` it offers "Hoàn tác" for a few seconds. */
export function toast(text: string, undo?: () => Promise<unknown>) {
  show({ id: ++seq, text, undo });
}

export function Toasts() {
  const [t, setT] = useState<Toast | null>(null);
  useEffect(() => { show = setT; return () => { show = () => {}; }; }, []);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => setT((cur) => (cur?.id === t.id ? null : cur)), t.undo ? 7000 : 4000);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  const undo = async () => {
    setT(null);
    try { await t.undo!(); } catch (e) { toast("Không hoàn tác được: " + (e as Error).message); }
  };
  return (
    <div class="toast" role="status">
      <span>{t.text}</span>
      {t.undo && <button type="button" onClick={undo}>Hoàn tác</button>}
    </div>
  );
}

/** Loading failed: say so and offer another try, instead of showing an empty list. */
export function LoadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div class="err row" role="alert" style="gap:10px;align-items:center">
      <span class="grow">{text}</span>
      <button type="button" onClick={onRetry}>Thử lại</button>
    </div>
  );
}
