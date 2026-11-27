import { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import { Icon } from "../Icon";
import { haptic } from "./confetti";

export function SwipeItem({
  children,
  onDelete,
}: {
  children: ComponentChildren;
  onDelete: () => void;
}) {
  const startX = useRef(0);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const fired = useRef(false);

  const onStart = (x: number) => {
    startX.current = x;
    fired.current = false;
    setDragging(true);
  };
  const onMove = (x: number) => {
    if (!dragging) return;
    const d = Math.min(0, x - startX.current);
    setDx(d);
    if (d < -72 && !fired.current) {
      fired.current = true;
      haptic(10);
    }
  };
  const onEnd = () => {
    setDragging(false);
    if (dx < -88) {
      onDelete();
      setDx(0);
    } else {
      setDx(0);
    }
  };

  return (
    <div class="swipe-item" style="margin-bottom:8px">
      <div class="swipe-reveal"><Icon name="trash" size={20} /></div>
      <div
        class={`swipe-front ${dragging ? "dragging" : ""}`}
        style={`transform:translateX(${dx}px)`}
        onTouchStart={(e) => onStart(e.touches[0].clientX)}
        onTouchMove={(e) => onMove(e.touches[0].clientX)}
        onTouchEnd={onEnd}
        onMouseDown={(e) => onStart(e.clientX)}
        onMouseMove={(e) => { if (e.buttons === 1) onMove(e.clientX); }}
        onMouseUp={onEnd}
        onMouseLeave={() => { if (dragging) onEnd(); }}
      >
        {children}
      </div>
    </div>
  );
}
