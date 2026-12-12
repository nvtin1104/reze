import { useEffect, useRef, useState } from "preact/hooks";
import "./pet.css";

const key = "reze.pet";
function read() {
  let p;
  try { p = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
  return { enabled: p?.enabled !== false, hearts: p?.hearts !== false,
    size: [48, 64, 80].includes(p?.size) ? Number(p.size) : 64 };
}
type Preferences = ReturnType<typeof read>;
let current = read();

export function PetSettings() {
  const [prefs, set] = useState(current);
  function save(change: Partial<Preferences>) {
    current = { ...current, ...change };
    set(current);
    try { localStorage.setItem(key, JSON.stringify(current)); } catch {}
    window.dispatchEvent(new Event(key));
  }
  return <section class="card">
    <h3>Reze Pet</h3>
    <label class="toggle"><input type="checkbox" checked={prefs.enabled}
      onChange={() => save({ enabled: !prefs.enabled })}/>Reze tự đi chơi trên giao diện</label>
    <div><label>Kích thước <select value={prefs.size} onChange={e => save({ size: +e.currentTarget.value })}>
      {[48,64,80].map(n => <option value={n} key={n}>{n}px</option>)}
    </select></label></div>
    <label class="toggle"><input type="checkbox" checked={prefs.hearts}
      onChange={() => save({ hearts: !prefs.hearts })}/>Thả tim khi nhấp chuột</label>
    <p class="muted">Áp dụng trên trình duyệt này khi dùng chuột và bật hiệu ứng chuyển động.</p>
  </section>;
}

export function RezePet() {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const media = matchMedia("(any-pointer: fine) and (any-hover: hover) and (prefers-reduced-motion: no-preference)");
    let stop: (() => void) | undefined;
    let version = 0;
    async function refresh() {
      const id = ++version;
      stop?.();
      stop = undefined;
      if (!current.enabled || !media.matches) return;
      try {
        const { createPet } = await import("./petModel");
        if (version === id && layer.current) stop = roam(layer.current, createPet);
      } catch (error) { console.warn("Reze Pet", error); }
    }
    media.addEventListener("change", refresh);
    window.addEventListener(key, refresh);
    refresh();
    return () => {
      version++;
      stop?.();
      media.removeEventListener("change", refresh);
      window.removeEventListener(key, refresh);
    };
  }, []);
  return <div hidden ref={layer} class="reze-pet" aria-hidden="true"/>;
}

type Ledge = { element: Element; fraction: number };
const surfaces = ".hero,.card,.bento-cell,.side-profile,.sidenav-list a,.today-tabs,.seg,.item,.compose,.bubble,.page-head,.demo-btn,.keep-card,.keep-composer-bar,.keep-modal,.sheet";

function point(ledge: Ledge, size: number) {
  const { element, fraction } = ledge;
  if (!element.isConnected || element.closest('[aria-hidden="true"]')) return;
  const rect = element.getBoundingClientRect();
  const left = Math.max(rect.left, 0), right = Math.min(rect.right, innerWidth);
  if (right - left < size * 1.4 || rect.height < 16 || rect.top < size + 8 || rect.top > innerHeight - 5) return;
  const x = left + size * .65 + fraction * (right - left - size * 1.3);
  const hit = document.elementFromPoint(x, rect.top + 4);
  if (!hit || !element.contains(hit)) return;
  return { x, y: rect.top };
}

function choose(size: number, previous?: Ledge) {
  const choices: Ledge[] = [];
  for (const element of document.querySelectorAll(surfaces)) {
    if (element === previous?.element) continue;
    const ledge = { element, fraction: .68 + Math.random() * .24 };
    if (point(ledge, size)) choices.push(ledge);
    if (choices.length === 24) break;
  }
  const preferred = choices.filter(l => !l.element.matches(".sidenav-list a,.side-profile,.page-head,.demo-btn"));
  const pool = preferred.length && Math.random() < .85 ? preferred : choices;
  return pool[Math.floor(Math.random() * pool.length)];
}

function roam(layer: HTMLDivElement, create: typeof import("./petModel").createPet) {
  const canvas = document.createElement("canvas");
  const pet = create(canvas);
  const nap = document.createElement("span");
  nap.textContent = "zZ";
  layer.replaceChildren(canvas, nap);
  const size = current.size;
  const scale = size / 31.5;
  layer.style.width = 40 * scale + "px";
  const events = new AbortController();
  const options = { signal: events.signal };
  let frame = 0, last = 0, clicked = -Infinity, yaw = 0;
  let ledge: Ledge | undefined;
  let origin: Ledge | undefined;
  let phase: "walk" | "wave" | "sleep" | "jump" = "walk";
  let start = 0, duration = 0, from = 0, to = 0, visits = 0;
  function begin(next: typeof phase, now: number, ms: number) {
    phase = next;
    layer.dataset.action = next;
    start = now;
    duration = ms;
  }
  function walk(place: Ledge, now: number) {
    from = place.fraction;
    const width = place.element.getBoundingClientRect().width;
    const step = Math.min(.48, 145 / width);
    to = from > .5 ? from - step : from + step;
    begin("walk", now, 1300 + step * width * 9);
  }
  function stop() {
    events.abort();
    cancelAnimationFrame(frame);
    layer.hidden = true;
    pet.dispose();
    layer.replaceChildren();
  }
  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const dt = now - last;
    if (dt < (layer.hidden ? 250 : phase === "sleep" ? 50 : 16)) return;
    last = now;
    let pos = ledge && point(ledge, size);
    if (!pos || !ledge) {
      ledge = choose(size);
      pos = ledge && point(ledge, size);
      if (!pos || !ledge) { layer.hidden = true; return; }
      walk(ledge, now);
    }
    if (now - start >= duration) {
      if (phase === "walk") {
        if (++visits % 2) begin("wave", now, 2200);
        else begin("sleep", now, 5600);
      } else if (phase === "jump") walk(ledge, now);
      else {
        const next = choose(size, ledge);
        const landing = next && point(next, size);
        if (landing) {
          origin = ledge;
          ledge = next;
          begin("jump", now, Math.min(1400, 600 + Math.abs(landing.x - pos.x)));
          pos = landing;
        } else walk(ledge, now);
      }
    }
    const u = (now - start) / duration;
    const ease = u * u * (3 - 2 * u);
    const envelope = Math.min(1, u * 6, (1 - u) * 6);
    let angle = -.22, jump = 0;
    if (phase === "walk") {
      ledge.fraction = from + (to - from) * ease;
      angle = Math.sign(to - from) * 1.05;
      const target = point(ledge, size);
      if (!target) { ledge = undefined; layer.hidden = true; return; }
      pos = target;
    } else if (phase === "jump" && origin) {
      const a = point(origin, size);
      if (a) {
        angle = Math.sign(pos.x - a.x) * .95;
        jump = Math.sin(Math.PI * u);
        pos.x = a.x + (pos.x - a.x) * ease;
        pos.y = Math.max(size + 5, a.y + (pos.y - a.y) * ease - jump * size * 1.25);
      } else walk(ledge, now);
    }
    yaw += (angle - yaw) * (1 - Math.exp(-dt / 110));
    const sleep = phase === "sleep" ? envelope : 0;
    const click = Math.sin(Math.PI * Math.min(1, Math.max(0, now - clicked) / 420));
    try {
      pet.draw(now / 1000, phase === "walk" ? envelope : 0, yaw, jump, sleep,
        phase === "wave" ? envelope : 0, click);
    } catch (error) { stop(); console.warn("Reze Pet", error); return; }
    layer.style.transform = `translate3d(${pos.x - 20 * scale}px,${pos.y - 36 * scale}px,0)`;
    nap.hidden = sleep < .65;
    layer.hidden = false;
  }
  function click(e: MouseEvent) {
    if (layer.hidden || e.button !== 0 || !e.detail || !(e.target instanceof Node) ||
        !ledge?.element.contains(e.target)) return;
    clicked = performance.now();
    if (phase === "sleep") begin("wave", clicked, 2000);
    if (!current.hearts) return;
    for (const i of [-1.5,-.5,.5,1.5]) {
      const heart = document.createElement("i");
      layer.append(heart);
      heart.animate([
        { transform: "scale(.5)", opacity: 1 },
        { transform: "translate(" + i*17 + "px,-24px)", opacity: 1, offset: .55 },
        { transform: "translate(" + i*23 + "px,-45px)", opacity: 0 }
      ], { duration: 620, delay: Math.abs(i)*45, fill: "both" }).onfinish = () => heart.remove();
    }
  }
  window.addEventListener("click", click, { ...options, capture: true });
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(frame);
    if (!document.hidden) frame = requestAnimationFrame(tick);
  }, options);
  canvas.addEventListener("webglcontextlost", stop, options);
  frame = requestAnimationFrame(tick);
  return stop;
}
