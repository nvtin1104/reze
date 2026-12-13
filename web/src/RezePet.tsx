import { useEffect, useRef, useState } from "preact/hooks";
import "./pet.css";
import type { Model, Outfit } from "./petModel";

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
    model: (p?.model === "anime" ? "anime" : "natural") as Model,
    outfit: (Object.hasOwn(outfits,p?.outfit) ? p.outfit : "classic") as Outfit,
    size: sizes.includes(p?.size) ? Number(p.size) : 104 };
}
type Preferences = ReturnType<typeof read>;
let current = read();

const ids = Object.keys(outfits) as Outfit[];
const captions = ["Sơ mi", "Dạo phố", "Thể thao", "Tạp dề", "Ca tối"];
const petMedia = "(any-pointer: fine) and (any-hover: hover) and (prefers-reduced-motion: no-preference)";

// Timing shared by the ledge loop and the wardrobe preview.
const WAVE_MS = 2200, SLEEP_MS = 7600, WAKE_MS = 1580;
// Seconds from lying down to the seated key pose, the pause there, and the roll onto one side.
const SIT_S = 1.05, PAUSE_S = 1.62, ROLL_S = 1.22;
const SETTLED_MS = (PAUSE_S + ROLL_S) * 1000;

function Preview({ model, outfit }: Pick<Preferences,"model"|"outfit">) {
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
    const u=t/[1,1.1,1.9,1.9,4,SLEEP_MS/1000][action]%1;
    const blend=Math.min(1,u*7,(1-u)*7);
    const flight=Math.min(1,Math.max(0,(u-.34)/.36));
    const rest=action===4 ? .5*Math.min(1,u*4,(1-u)*4) : action===5 ? restPose(u) : 0;
    view.current?.draw(t,action===1?1:0,angle*Math.PI/180,action===3?blend:0,rest,
      action===2?blend:0,0,u*2*Math.PI,u,action===3?Math.sin(flight*Math.PI)**2:0,true);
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
      view.current=createPet(canvas,model,asset);
      host.current.replaceChildren(canvas);
      render.current();
    }).catch(()=>{if(!closed) fail(true);});
    return ()=>{
      closed=true;
      view.current?.dispose();
      view.current=null;
      canvas.remove();
    };
  },[model,outfit]);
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
      {["Dừng","Đi bộ","Vẫy tay","Nhảy","Ngồi","Nằm"].map((text,i)=>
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
      <Preview model={prefs.model} outfit={prefs.outfit}/>
      <div class="pet-choices">
        <div><strong>Kiểu nhân vật</strong>
          <div class="pet-models">
            {(["anime","natural"] as const).map(id=><button type="button" key={id}
              aria-pressed={prefs.model===id} onClick={()=>save({model:id})}>
              {id==="anime" ? "Anime 3D" : "Tỷ lệ gốc · GLB"}
            </button>)}
          </div>
        </div>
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
      const look = JSON.stringify([current.enabled, current.model, current.outfit, current.size, media.matches]);
      if (e?.type === key && look === shown) return;
      shown = look;
      const id = ++version;
      stop?.();
      stop = undefined;
      if (!current.enabled || !media.matches) return;
      try {
        const { createPet, loadPet } = await import("./petModel");
        const asset=await loadPet(current.outfit);
        if (version === id && layer.current) stop = roam(layer.current, canvas=>createPet(canvas,current.model,asset));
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
    if (element.closest(".pet-studio") || element === previous?.element) continue;
    const ledge = { element, fraction: .68 + Math.random() * .24 };
    if (point(ledge, size)) choices.push(ledge);
    if (choices.length === 24) break;
  }
  const preferred = choices.filter(l => !l.element.matches(".sidenav-list a,.side-profile,.page-head,.demo-btn"));
  const pool = preferred.length && Math.random() < .85 ? preferred : choices;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Pause on the seated pose before lowering onto one side and again on waking.
function restPose(u:number) {
  const seconds=Math.min(u,1-u)*SLEEP_MS/1000;
  return .5*(Math.min(1,seconds/SIT_S)+Math.min(1,Math.max(0,seconds-PAUSE_S)/ROLL_S));
}

function roam(layer: HTMLDivElement, create: (canvas:HTMLCanvasElement)=>ReturnType<typeof import("./petModel").createPet>) {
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
  let waking = 0, sleep = 0;
  const smooth = (x:number) => {
    const t=Math.min(1,Math.max(0,x));
    return t*t*(3-2*t);
  };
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
    if (layer.hidden && dt < 250) return;
    // Only slow the clock once the character is fully at rest.
    if (phase === "sleep" && sleep === 1 && now-start < duration-SETTLED_MS && dt < 48) return;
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
        if (++visits % 2) begin("wave", now, WAVE_MS);
        else begin("sleep", now, SLEEP_MS);
      } else if (phase === "jump") walk(ledge, now);
      else {
        const next = choose(size, ledge);
        const landing = next && point(next, size);
        if (landing) {
          origin = ledge;
          ledge = next;
          begin("jump", now, Math.min(1900, 1330 + .5*Math.hypot(landing.x-pos.x,landing.y-pos.y)));
          pos = landing;
        } else walk(ledge, now);
      }
    }
    // Fall back to walking before sampling the phase clock if the takeoff ledge is gone.
    const takeoff = phase === "jump" ? origin && point(origin, size) : undefined;
    if (phase === "jump" && !takeoff) walk(ledge, now);
    const u = Math.max(0,(now - start) / duration);
    const ease = smooth(u);
    const envelope = smooth(Math.min(u,1-u)*5);
    let angle = -.22, jump = 0, gait = 0, airborne=0;
    if (phase === "walk") {
      ledge.fraction = from + (to - from) * ease;
      // Match steps to distance travelled along the ledge, even during acceleration.
      const bounds = ledge.element.getBoundingClientRect();
      const span = Math.min(innerWidth, bounds.right) - Math.max(0, bounds.left) - size * 1.3;
      gait = Math.abs(ledge.fraction - from) * span * Math.PI / (12 * scale);
      angle = Math.sign(to - from) * .81 * envelope - .22 * (1-envelope);
      const target = point(ledge, size);
      if (!target) { ledge = undefined; layer.hidden = true; return; }
      pos = target;
    } else if (phase === "jump" && takeoff) {
      const a = takeoff;
      // CMU 83_42: crouch, takeoff, flight, landing, recovery.
      jump = envelope;
      const flight=Math.min(1,Math.max(0,(u-.34)/.36));
      airborne = Math.sin(Math.PI*flight)**2;
      angle = -.22 + (Math.sign(pos.x-a.x)*.95+.22)*jump;
      pos.x = a.x + (pos.x - a.x) * smooth(flight);
      const baseline=a.y + (pos.y - a.y) * smooth(flight);
      const room=Math.max(0,baseline-size-5);
      pos.y = baseline - airborne * Math.min(size*.92,room*.85);
    }
    yaw += (angle - yaw) * (1 - Math.exp(-dt / 110));
    sleep = phase === "sleep" ? restPose(u) : Math.max(0,waking-(now-clicked)/WAKE_MS);
    const waveProgress=phase==="wave" ? Math.max(0,1-(duration-(now-start))/WAVE_MS) : u;
    const click = Math.sin(Math.PI * Math.min(1,Math.max(0,now-clicked)/480))**2 * (1-sleep);
    try {
      pet.draw(now / 1000, phase === "walk" ? envelope : 0, yaw, jump, sleep,
        phase === "wave" ? smooth(Math.min(waveProgress,1-waveProgress)*5) : 0, click, gait,waveProgress,airborne);
    } catch (error) { stop(); console.warn("Reze Pet", error); return; }
    layer.style.transform = `translate3d(${pos.x - 20 * scale}px,${pos.y - 36 * scale}px,0)`;
    nap.hidden = sleep < .95;
    layer.hidden = false;
  }
  function click(e: MouseEvent) {
    if (layer.hidden || e.button !== 0 || !e.detail) return;
    // The layer ignores pointer events, so test the click against the character's box.
    const box = canvas.getBoundingClientRect();
    if (e.clientX < box.left + box.width*.25 || e.clientX > box.right - box.width*.25 ||
        e.clientY < box.top + box.height*.15 || e.clientY > box.bottom) return;
    clicked = performance.now();
    waking = sleep;
    if (phase === "sleep") begin("wave", clicked, WAVE_MS+WAKE_MS*waking);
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
