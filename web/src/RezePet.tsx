import { useEffect, useRef, useState } from "preact/hooks";
import "./pet.css";
import type { Outfit } from "./petModel";

const outfits: Record<Outfit,string> = {
  classic: "Sơ mi trắng",
  street: "Dạo phố · Ba lô",
  sport: "Thể thao",
  cafe: "Cà phê · Quần short",
  shift: "Cà phê · Quần jeans",
};

const key = "reze.pet";
const sizes = [48, 64, 80, 104, 128, 160, 192];
function read() {
  let p;
  try { p = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
  return { enabled: p?.enabled !== false, hearts: p?.hearts !== false,
    outfit: (Object.hasOwn(outfits,p?.outfit) ? p.outfit : "classic") as Outfit,
    size: sizes.includes(p?.size) ? Number(p.size) : 104 };
}
type Preferences = ReturnType<typeof read>;
let current = read();

const ids = Object.keys(outfits) as Outfit[];
const captions = ["Sơ mi", "Dạo phố", "Thể thao", "Tạp dề", "Ca tối"];
const petMedia = "(any-pointer: fine) and (any-hover: hover) and (prefers-reduced-motion: no-preference)";

// Timing shared by the ledge loop and the wardrobe preview.
const WAVE_MS = 2200, SIT_MS = 900, IDLE_SIT_MS = 9000, SWING_S = 6;

function Preview({ outfit }: Pick<Preferences,"outfit">) {
  const host = useRef<HTMLDivElement>(null);
  const [angle, rotate] = useState(-12);
  const [portrait, zoom] = useState(false);
  const [action, setAction] = useState(0);
  const elapsed = useRef(0);
  const [failed, fail] = useState(false);
  const drag = useRef({x:0,angle:0});
  const view = useRef<ReturnType<typeof import("./petModel").createPet> | null>(null);
  const render = useRef(()=>{});
  render.current = () => {
    view.current?.frame(portrait);
    const t=elapsed.current;
    const u=t/[1,1.1,1.9,1.9,4,SWING_S][action]%1;
    const blend=Math.min(1,u*7,(1-u)*7);
    const flight=Math.min(1,Math.max(0,(u-.34)/.36));
    const swinging=action===5;
    // While swinging, wave once in the second half of the loop.
    const waveU=swinging ? (u-.5)/(WAVE_MS/1000/SWING_S) : u;
    const wave=action===2 ? blend : swinging && waveU>0 && waveU<1 ? Math.min(1,waveU*5,(1-waveU)*5) : 0;
    const rest=action===4 ? Math.min(1,u*4,(1-u)*4) : swinging ? 1 : 0;
    view.current?.draw(t,action===1?1:0,angle*Math.PI/180,action===3?blend:0,rest,
      wave,0,u*2*Math.PI,swinging ? waveU : u,action===3?Math.sin(flight*Math.PI)**2:0,true,swinging ? 1 : 0);
  };
  useEffect(()=>{
    let frame=0;
    const start=performance.now();
    function tick(now:number){
      elapsed.current=(now-start)/1000;
      render.current();
      if(action) frame=requestAnimationFrame(tick);
    }
    tick(start);
    return ()=>cancelAnimationFrame(frame);
  },[action]);
  useEffect(()=>render.current(),[angle,portrait]);
  useEffect(() => {
    let closed=false;
    const canvas=document.createElement("canvas");
    fail(false);
    import("./petModel").then(async ({createPet,loadPet})=>{
      const asset=await loadPet(outfit);
      if(closed || !host.current) return;
      view.current=createPet(canvas,asset);
      host.current.replaceChildren(canvas);
      render.current();
    }).catch(()=>{if(!closed) fail(true);});
    return ()=>{
      closed=true;
      view.current?.dispose();
      view.current=null;
      canvas.remove();
    };
  },[outfit]);
  return <div class="pet-preview">
    <div class="pet-camera">
      {[false,true].map((p,i)=><button type="button" aria-pressed={portrait===p}
        onClick={()=>{if(p && action>=4) setAction(0);zoom(p);}}>{i ? "Cận mặt" : "Toàn thân"}</button>)}
    </div>
    <div class={portrait ? "pet-stage close" : "pet-stage"} ref={host} aria-hidden="true"
      onPointerDown={e=>{
        drag.current={x:e.clientX,angle};
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e=>{
        if(!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const a=Math.round(drag.current.angle+(e.clientX-drag.current.x)*1.4);
        rotate(((a+180)%360+360)%360-180);
      }}/>
    {failed ? <small>Không thể xem trước 3D trên thiết bị này.</small> :
      <div class="pet-rotate">
        <button type="button" title="Quay về chính diện" aria-label="Quay về chính diện" onClick={()=>rotate(0)}>↺</button>
        <input type="range" aria-label="Xoay mẫu" min="-180" max="180" value={angle}
          onInput={e=>rotate(+e.currentTarget.value)}/>
        <output>{angle}°</output>
      </div>}
    <div class="pet-actions" role="group" aria-label="Xem chuyển động">
      {["Dừng","Đi bộ","Vẫy tay","Nhảy","Ngồi","Xích đu"].map((text,i)=>
        <button type="button" key={text} aria-pressed={action===i}
          onClick={()=>{setAction(i);if(i) zoom(false);}}>{text}</button>)}
    </div>
  </div>;
}

export function PetSettings() {
  const [prefs,set]=useState(current);
  const supported=matchMedia(petMedia).matches;
  function save(change: Partial<Preferences>) {
    current = { ...current, ...change };
    set(current);
    try { localStorage.setItem(key, JSON.stringify(current)); } catch {}
    window.dispatchEvent(new Event(key));
  }
  return <section class="card pet-studio">
    <div class="pet-title"><h3>Tủ đồ Reze</h3>
      <label>Hiện pet<input type="checkbox" role="switch" checked={prefs.enabled}
        onChange={()=>save({enabled:!prefs.enabled})}/></label>
    </div>
    <div class="pet-wardrobe">
      <Preview outfit={prefs.outfit}/>
      <div class="pet-choices">
        <div><div class="pet-line"><strong>Trang phục</strong><span>{outfits[prefs.outfit]}</span></div>
          <div class="pet-outfits">
            {ids.map((id,i)=><button type="button" key={id} title={outfits[id]} aria-label={outfits[id]}
              aria-pressed={prefs.outfit===id} onClick={()=>save({outfit:id})}>
              <div><img src={`/models/thumbs/${id}.webp`} alt="" loading="lazy" decoding="async"/></div>
              {captions[i]}
            </button>)}
          </div>
        </div>
        <label><div class="pet-line"><strong>Kích thước trên trang</strong><span>{prefs.size} px</span></div>
          <input type="range" aria-label="Kích thước" aria-valuetext={prefs.size+" px"} min="0" max={sizes.length-1}
            value={sizes.indexOf(prefs.size)} onChange={e=>save({size:sizes[+e.currentTarget.value]})}/>
        </label>
        <label class="pet-line">Thả tim khi nhấp chuột<input type="checkbox" role="switch"
          checked={prefs.hearts} onChange={()=>save({hearts:!prefs.hearts})}/></label>
      </div>
    </div>
    {!supported && <small>Pet chỉ hiện trên máy có chuột và khi không bật chế độ giảm chuyển động.</small>}
    <small>Kéo để xoay Reze. Lựa chọn được lưu trên trình duyệt này.</small>
  </section>;
}

export function RezePet() {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const media = matchMedia(petMedia);
    let stop: (() => void) | undefined;
    let version = 0, shown = "";
    async function refresh(e?: Event) {
      // Hearts are read on every click, so toggling them keeps the running pet.
      const look = JSON.stringify([current.enabled, current.outfit, current.size, media.matches]);
      if (e?.type === key && look === shown) return;
      shown = look;
      const id = ++version;
      stop?.();
      stop = undefined;
      if (!current.enabled || !media.matches) return;
      try {
        const { createPet, loadPet } = await import("./petModel");
        const asset=await loadPet(current.outfit);
        if (version === id && layer.current) stop = roam(layer.current, canvas=>createPet(canvas,asset));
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


// Surfaces the pet can stand on. Their top edges are the paths it walks along.
const surfaces = ".hero,.card,.bento-cell,.side-profile,.sidenav-list a,.today-tabs,.seg,.item,.compose,.bubble,.page-head,.demo-btn,.keep-card,.keep-composer-bar,.keep-modal,.sheet";
// Menu-like items where the pet sits on the edge and swings its legs.
const menus = ".sidenav-list a,.today-tabs,.seg";

// A walkable top edge: the range the character's centre may occupy, and its height.
// null stands for the bottom of the viewport, a floor that links every column.
type Span = { left: number; right: number; y: number };
type Spot = { element: Element | null; fraction: number };
type Step = { kind: "walk"; to: number } | { kind: "hop"; element: Element | null; to: number };

function span(element: Element | null, size: number): Span | undefined {
  const pad = size * .65;
  if (!element) return { left: pad, right: innerWidth - pad, y: innerHeight - 6 };
  if (!element.isConnected || element.closest('[aria-hidden="true"],.pet-studio')) return;
  const rect = element.getBoundingClientRect();
  const left = Math.max(rect.left, 0) + pad, right = Math.min(rect.right, innerWidth) - pad;
  if (right < left || rect.height < 16 || rect.top < size + 8 || rect.top > innerHeight - 8) return;
  const hit = document.elementFromPoint((left + right) / 2, rect.top + 4);
  if (!hit || !element.contains(hit)) return;
  return { left, right, y: rect.top };
}
const at = (s: Span, fraction: number) => s.left + fraction * (s.right - s.left);
const fractionAt = (s: Span, x: number) => s.right > s.left ? Math.min(1, Math.max(0, (x - s.left) / (s.right - s.left))) : .5;

function ledges(size: number) {
  const found: (Element | null)[] = [null];
  for (const element of document.querySelectorAll(surfaces)) {
    if (span(element, size)) found.push(element);
    if (found.length > 80) break;
  }
  return found;
}

// Shortest route along edges: walk horizontally, then hop straight up or down
// onto another edge that overlaps at that x. Never moves diagonally.
function plan(from: Spot, goal: Element, goalX: number, size: number): Step[] | undefined {
  const nodes = ledges(size);
  if (!nodes.includes(from.element)) nodes.push(from.element);
  const spans = nodes.map(n => span(n, size));
  const start = nodes.indexOf(from.element), end = nodes.indexOf(goal);
  if (end < 0 || !spans[start] || !spans[end]) return;
  const cost = nodes.map(() => Infinity), x = nodes.map(() => 0);
  const prev = nodes.map(() => -1), done = nodes.map(() => false);
  cost[start] = 0;
  x[start] = at(spans[start]!, from.fraction);
  for (;;) {
    let a = -1;
    for (let i = 0; i < nodes.length; i++) if (!done[i] && cost[i] < Infinity && (a < 0 || cost[i] < cost[a])) a = i;
    if (a < 0 || a === end) break;
    done[a] = true;
    const sa = spans[a]!;
    nodes.forEach((n, b) => {
      const sb = spans[b];
      if (done[b] || !sb || b === a) return;
      const l = Math.max(sa.left, sb.left), r = Math.min(sa.right, sb.right);
      if (r < l) return;
      const hop = Math.min(r, Math.max(l, x[a]));
      const c = cost[a] + Math.abs(x[a] - hop) + Math.abs(sa.y - sb.y) * 1.4 + 80 + (n ? 0 : 260);
      if (c < cost[b]) { cost[b] = c; x[b] = hop; prev[b] = a; }
    });
  }
  if (cost[end] === Infinity) return;
  const chain: number[] = [];
  for (let i = end; i >= 0; i = prev[i]) chain.unshift(i);
  const steps: Step[] = [];
  chain.forEach((n, i) => {
    const here = spans[n]!;
    const leave = i + 1 < chain.length ? x[chain[i + 1]] : Math.min(here.right, Math.max(here.left, goalX));
    steps.push({ kind: "walk", to: fractionAt(here, leave) });
    if (i + 1 < chain.length) {
      const next = chain[i + 1];
      steps.push({ kind: "hop", element: nodes[next], to: fractionAt(spans[next]!, x[next]) });
    }
  });
  return steps;
}

function roam(layer: HTMLDivElement, create: (canvas:HTMLCanvasElement)=>ReturnType<typeof import("./petModel").createPet>) {
  const canvas = document.createElement("canvas");
  const pet = create(canvas);
  layer.replaceChildren(canvas);
  const size = current.size;
  const scale = size / 31.5;
  layer.style.width = 40 * scale + "px";
  const events = new AbortController();
  const options = { signal: events.signal };
  const smooth = (v:number) => {
    const t=Math.min(1,Math.max(0,v));
    return t*t*(3-2*t);
  };

  let spot: Spot | undefined;
  let steps: Step[] = [];
  let goal: { element: Element; x: number } | undefined;
  type Mode = "idle" | "walk" | "hop" | "sit" | "stand";
  let mode: Mode = "idle", start = 0, duration = 0;
  let fromFraction = 0, toFraction = 0, hopFrom = 0, hopTo: Element | null = null;
  let rest = 0, swing = 0, restFrom = 0, swingFrom = 0, swingTo = 0;
  let idleSince = 0, nextWave = Infinity, waveAt = -Infinity, clicked = -Infinity;
  let frame = 0, last = 0, yaw = -.22, lastX = innerWidth / 2, lastY = innerHeight / 2;
  let pending = 0;
  let pointer: { x: number; y: number } | undefined, lookX = 0, lookY = 0;

  function begin(next: Mode, now: number, ms: number) {
    mode = next;
    start = now;
    duration = ms;
  }
  function sitDown(now: number) {
    restFrom = rest;
    swingFrom = swing;
    swingTo = spot?.element?.matches(menus) ? 1 : 0;
    begin("sit", now, SIT_MS);
  }
  function settle(now: number) {
    begin("idle", now, Infinity);
    idleSince = now;
    nextWave = now + 6000 + Math.random() * 6000;
    if (rest < 1 && spot?.element?.matches(menus)) sitDown(now);
  }
  // Take the next step of the route, standing up first if seated.
  function advance(now: number): void {
    if (goal && spot) {
      steps = plan(spot, goal.element, goal.x, size) ?? [];
      goal = undefined;
    }
    if (steps.length && rest > .001) {
      restFrom = rest;
      swingFrom = swing;
      begin("stand", now, SIT_MS * .8);
      return;
    }
    const step = steps.shift();
    const here = spot && span(spot.element, size);
    if (!step || !spot || !here) return settle(now);
    if (step.kind === "walk") {
      fromFraction = spot.fraction;
      toFraction = step.to;
      const distance = Math.abs(toFraction - fromFraction) * (here.right - here.left);
      if (distance < 3) return advance(now);
      begin("walk", now, 350 + distance * 7);
    } else {
      const target = span(step.element, size);
      if (!target) { steps = []; return settle(now); }
      hopFrom = here.y;
      hopTo = step.element;
      toFraction = step.to;
      begin("hop", now, 760 + Math.min(1000, Math.abs(target.y - here.y) * 1.1));
    }
  }
  // Put the pet on the closest visible edge when its own edge scrolls away or is removed.
  function relocate(now: number) {
    let best: Spot | undefined, distance = Infinity;
    for (const element of ledges(size)) {
      const s = span(element, size)!;
      const x = Math.min(s.right, Math.max(s.left, lastX));
      const d = Math.abs(x - lastX) + Math.abs(s.y - lastY) + (element ? 0 : 400);
      if (d < distance) { distance = d; best = { element, fraction: fractionAt(s, x) }; }
    }
    spot = best;
    steps = [];
    rest = swing = 0;
    layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 });
    settle(now);
  }
  function hearts() {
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
  function greet(now: number) {
    if (mode === "walk" || mode === "hop") return;
    waveAt = now;
    nextWave = now + WAVE_MS + 7000 + Math.random() * 6000;
  }
  function stop() {
    events.abort();
    clearTimeout(pending);
    cancelAnimationFrame(frame);
    layer.hidden = true;
    pet.dispose();
    layer.replaceChildren();
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const dt = now - last;
    if (layer.hidden && dt < 250) return;
    last = now;
    let here = spot && span(spot.element, size);
    if (!spot || !here || mode === "hop" && !span(hopTo, size)) {
      relocate(now);
      here = spot && span(spot.element, size);
      if (!spot || !here) { layer.hidden = true; return; }
    }
    if (mode === "idle" && goal) advance(now);
    else if (now - start >= duration) {
      if (mode === "hop") spot = { element: hopTo, fraction: toFraction };
      if (mode === "walk") spot.fraction = toFraction;
      if (mode === "sit") { rest = 1; swing = swingTo; settle(now); }
      else if (mode !== "idle") advance(now);
      here = span(spot.element, size) ?? here;
    }
    if (mode === "idle" && rest === 0 && now - idleSince > IDLE_SIT_MS) sitDown(now);
    if (mode === "idle" && rest === 1 && now > nextWave) {
      greet(now);
      hearts();
    }

    const u = duration === Infinity ? 0 : Math.max(0, Math.min(1, (now - start) / duration));
    const ease = smooth(u), envelope = smooth(Math.min(u, 1-u) * 5);
    let x = at(here, spot.fraction), y = here.y;
    let angle = -.22, walk = 0, gait = 0, jump = 0, airborne = 0;
    if (mode === "walk") {
      spot.fraction = fromFraction + (toFraction - fromFraction) * ease;
      x = at(here, spot.fraction);
      walk = envelope;
      gait = Math.abs(spot.fraction - fromFraction) * (here.right - here.left) * Math.PI / (12 * scale);
      angle = Math.sign(toFraction - fromFraction) * .81 * envelope - .22 * (1 - envelope);
    } else if (mode === "hop") {
      // Straight up or down: x stays on the landing spot, only y travels.
      const target = span(hopTo, size)!;
      x = at(target, toFraction);
      jump = envelope;
      const flight = Math.min(1, Math.max(0, (u - .34) / .36));
      airborne = Math.sin(Math.PI * flight) ** 2;
      const baseline = hopFrom + (target.y - hopFrom) * smooth(flight);
      y = baseline - airborne * Math.min(size * .6, Math.max(0, baseline - size - 5) * .85);
    } else if (mode === "sit") {
      rest = restFrom + (1 - restFrom) * ease;
      swing = swingFrom + (swingTo - swingFrom) * ease;
    } else if (mode === "stand") {
      rest = restFrom * (1 - ease);
      swing = swingFrom * (1 - ease);
    }
    lastX = x;
    lastY = y;
    yaw += (angle - yaw) * (1 - Math.exp(-dt / 110));
    const waving = (now - waveAt) / WAVE_MS;
    const wave = waving >= 0 && waving < 1 ? smooth(Math.min(waving, 1 - waving) * 5) : 0;
    const click = Math.sin(Math.PI * Math.min(1, Math.max(0, now - clicked) / 480)) ** 2 * (1 - rest);
    // Follow the cursor from the eyes, which sit about 28 units above the ledge standing
    // and 13.5 lower seated (the edge offset cancels out with the layer shift).
    const eyeY = y - (28 - 13.5 * rest) * scale;
    const toX = pointer ? Math.tanh((pointer.x - x) / 260) : 0;
    const toY = pointer ? Math.tanh((pointer.y - eyeY) / 260) : 0;
    const follow = 1 - Math.exp(-dt / 140);
    lookX += (toX - lookX) * follow;
    lookY += (toY - lookY) * follow;
    try {
      pet.draw(now / 1000, walk, yaw, jump, rest, wave, click, gait, wave ? waving : u, airborne, false, swing, lookX, lookY);
    } catch (error) { stop(); console.warn("Reze Pet", error); return; }
    layer.dataset.action = mode === "hop" ? "hop" : swing > .5 ? "swing" : mode;
    layer.style.transform = `translate3d(${x - 20 * scale}px,${y - 36 * scale + 8.5 * swing * scale}px,0)`;
    layer.hidden = false;
  }

  function click(e: MouseEvent) {
    if (e.button !== 0 || !e.detail) return;
    // The layer ignores pointer events, so test the click against the character's box.
    const box = canvas.getBoundingClientRect();
    if (!layer.hidden && e.clientX > box.left + box.width*.25 && e.clientX < box.right - box.width*.25 &&
        e.clientY > box.top + box.height*.15 && e.clientY < box.bottom) {
      clicked = performance.now();
      greet(clicked);
      hearts();
      return;
    }
    // Walk to whatever card or menu item was clicked, once the page has reacted to the click.
    const target = (e.target as Element | null)?.closest?.(surfaces);
    if (!target || target.closest(".pet-studio")) return;
    const x = e.clientX;
    clearTimeout(pending);
    pending = window.setTimeout(() => { if (span(target, size)) goal = { element: target, x }; }, 160);
  }

  // Start seated on the current menu item, or standing on the first visible card.
  const active = document.querySelector(".sidenav-list a.on,.sidenav-list a[aria-current]");
  const first = active && span(active, size) ? active : ledges(size)[1] ?? null;
  spot = { element: first, fraction: .5 };
  settle(performance.now());
  window.addEventListener("click", click, { ...options, capture: true });
  window.addEventListener("pointermove", e => { pointer = { x: e.clientX, y: e.clientY }; }, { ...options, passive: true });
  document.documentElement.addEventListener("pointerleave", () => { pointer = undefined; }, options);
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(frame);
    if (!document.hidden) frame = requestAnimationFrame(tick);
  }, options);
  canvas.addEventListener("webglcontextlost", stop, options);
  frame = requestAnimationFrame(tick);
  return stop;
}
