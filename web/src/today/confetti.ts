/** Tiny bomb-colored confetti burst at a point (viewport coords). */
export function burstConfetti(x: number, y: number, n = 14) {
  const layer = document.createElement("div");
  layer.className = "confetti-layer";
  document.body.appendChild(layer);
  const colors = ["#FF4C29", "#FF7A5C", "#5D3E5E", "#059669", "#FFB39F"];
  for (let i = 0; i < n; i++) {
    const bit = document.createElement("i");
    bit.className = "confetti-bit";
    const angle = (Math.PI * 2 * i) / n + Math.random() * 0.4;
    const dist = 36 + Math.random() * 56;
    bit.style.left = `${x}px`;
    bit.style.top = `${y}px`;
    bit.style.background = colors[i % colors.length];
    bit.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
    bit.style.setProperty("--dy", `${Math.sin(angle) * dist - 20}px`);
    layer.appendChild(bit);
  }
  setTimeout(() => layer.remove(), 750);
}

export function haptic(ms = 12) {
  try { navigator.vibrate?.(ms); } catch { /* ignore */ }
}
