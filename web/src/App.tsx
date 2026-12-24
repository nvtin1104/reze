import { useEffect, useRef, useState } from "preact/hooks";
import { api, ApiError, token, useHash } from "./api";
import { Icon, IconName, Logo } from "./Icon";
import { Chat } from "./pages/Chat";
import { Files } from "./pages/Files";
import { Notes } from "./pages/Notes";
import { Settings } from "./pages/Settings";
import { Setup, SetupState } from "./pages/Setup";
import { TgLogin } from "./pages/TgLogin";
import { Todos } from "./pages/Todos";
import { Avatar, useProfiles } from "./profile";
import { RezePet } from "./RezePet";
import { Toasts } from "./toast";

function Login({ onOk, loggedOut }: { onOk: () => void; loggedOut: boolean }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // null = still asking the Worker whether Telegram login is set up.
  const [tgOk, setTgOk] = useState<boolean | null>(null);
  const [demoOk, setDemoOk] = useState(false);
  const [usePw, setUsePw] = useState(false);
  const enterDemo = async () => {
    setBusy(true); setErr("");
    try {
      const r = await api<{ ok: boolean; token: string }>("/api/auth/demo", { method: "POST" });
      token.set(r.token);
      onOk();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    api<{ telegram: boolean; demo?: boolean; demo_auto?: boolean }>("/api/auth/methods")
      .then((r) => {
        setTgOk(r.telegram);
        setDemoOk(Boolean(r.demo));
        if (r.demo_auto && !loggedOut) enterDemo();
      })
      .catch(() => setTgOk(false));
  }, []);
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      // The browser keeps a session, not the password.
      const r = await api<{ token: string }>("/api/auth/password", { method: "POST", json: { password: pw } });
      token.set(r.token);
      onOk();
    }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div class={`auth-screen ${tgOk && !usePw ? "auth-wide" : ""}`}>
      <div class="hero">
        <Logo size={36} />
        <h1>Không Gian Cá Nhân Reze</h1>
        <p>Đăng nhập để mở không gian làm việc cùng Reze</p>
      </div>
      {tgOk && !usePw && (
        <div class="card auth-card">
          <label style="margin-top:0">Đăng nhập bằng Telegram</label>
          <TgLogin onOk={onOk} />
        </div>
      )}
      {tgOk === null ? null : tgOk && !usePw ? (
        <div class="auth-actions">
          {demoOk && (
            <button type="button" class="demo-btn" disabled={busy} onClick={enterDemo}>
              <Icon name="sparkle" size={14} /> {busy ? "Đang vào…" : "Vào chế độ dùng thử"}
            </button>
          )}
          <a href="#" onClick={(e) => { e.preventDefault(); setUsePw(true); }}>Đăng nhập bằng mật khẩu</a>
        </div>
      ) : (
        <>
          <form class="card auth-card" onSubmit={submit}>
            <label style="margin-top:0">Mật khẩu đăng nhập</label>
            <div class="field-icon">
              <Icon name="lock" size={14} />
              <input type="password" autoFocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} placeholder="Nhập mật khẩu của bạn" />
            </div>
            {err && <div class="err">{err}</div>}
            <p style="margin:12px 0 0"><button class="primary" style="width:100%" disabled={!pw.trim() || busy}>{busy ? "Đang kiểm tra…" : "Đăng nhập"}</button></p>
          </form>
          <div class="auth-actions">
            {demoOk && (
              <button type="button" class="demo-btn" disabled={busy} onClick={enterDemo}>
                <Icon name="sparkle" size={14} /> {busy ? "Đang vào…" : "Vào chế độ dùng thử"}
              </button>
            )}
            {tgOk && (
              <a href="#" onClick={(e) => { e.preventDefault(); setUsePw(false); }}>Quay lại đăng nhập bằng Telegram</a>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const TABS: [string, string, IconName][] = [
  ["today", "Hôm nay", "sparkle"],
  ["chat", "Trò chuyện", "chat"],
  ["notes", "Ghi chú", "note"],
  ["todos", "Lời nhắc", "bell"],
  ["files", "Tệp", "folder"],
  ["settings", "Cài đặt", "settings"],
];

const NAV_KEY = "reze_nav_collapsed";
const readCollapsed = () => { try { return localStorage.getItem(NAV_KEY) === "1"; } catch { return false; } };

export function App() {
  const [st, setSt] = useState<SetupState | null>(null);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const [hash, go] = useHash();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);
  // Keep visited routes mounted (hidden) so tab switches only toggle visibility.
  const visited = useRef(new Set<string>(["today"]));
  const [, bumpVisit] = useState(0);

  const refresh = async () => {
    const s = await api<SetupState>("/api/setup/state");
    setSt(s);
    if (!token.get()) { setAuthed(false); return; }
    // Only a refused token means "logged out"; a dropped connection must not throw the owner out.
    try { await api("/api/settings"); setAuthed(true); }
    catch (e) { if ((e as ApiError).status === 401) setAuthed(false); else throw e; }
  };
  useEffect(() => { refresh().catch(() => setSt({ error: true } as any)); }, []);
  useEffect(() => {
    const f = () => { token.clear(); setAuthed(false); };
    window.addEventListener("reze-unauth", f);
    return () => window.removeEventListener("reze-unauth", f);
  }, []);
  useEffect(() => { setDrawer(false); }, [hash]);
  const [tab, sub] = hash.split("/");
  const cur = tab || "today";
  if (cur !== "life" && !visited.current.has(cur)) {
    visited.current.add(cur);
  }
  // Warm routes off the animation frame so first paint stays stable.
  useEffect(() => {
    if (!authed) return;
    const warm = ["notes", "todos", "chat", "files", "settings"];
    let cancelled = false;
    const t = window.setTimeout(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        let added = false;
        for (const k of warm) {
          if (!visited.current.has(k)) { visited.current.add(k); added = true; }
        }
        if (added) bumpVisit((n) => n + 1);
      });
    }, 1200);
    return () => { cancelled = true; clearTimeout(t); };
  }, [authed]);
  // Legacy routes → #today
  useEffect(() => {
    if (cur === "board" || cur === "journal") go("today");
    else if (cur === "life" && sub !== "wallets" && sub !== "stats") go("today/spend");
  }, [cur, sub]);
  const toggle = () => setCollapsed((c) => { try { localStorage.setItem(NAV_KEY, c ? "0" : "1"); } catch {} return !c; });
  const seen = (k: string) => visited.current.has(k);

  if (!st || authed === null) return <div class="center"><div class="hero"><Logo size={56} /><p style="margin-top:14px">Đang tải…</p></div></div>;
  if ((st as any).error) return <div class="center"><div class="err">Không kết nối được máy chủ.</div><button class="primary" onClick={() => location.reload()}>Thử lại</button></div>;

  // First run only asks for an admin password; bot setup lives in Settings and never blocks the app.
  if (!st.has_admin) return <Setup st={st} onChange={refresh} />;
  if (!authed) return <Login onOk={() => { setLoggedOut(false); refresh(); }} loggedOut={loggedOut} />;

  // The pet only roams signed-in pages. It keeps the same slot so switching workspaces does not restart it.
  const withPet = (page: preact.JSX.Element) => <>{page}<RezePet /><Toasts /></>;
  if (cur === "life" && (sub === "wallets" || sub === "stats")) {
    return withPet(<LazyLife sub={sub} onSub={(s) => go(`life/${s}`)} onBack={() => go("today/spend")} />);
  }
  if (cur === "life") {
    return withPet(<div class="muted" style="padding:40px;text-align:center">Đang chuyển tới Hôm nay…</div>);
  }

  const curTab = TABS.find(([k]) => k === cur);
  const title = curTab?.[1] ?? "";
  const curIcon: IconName = curTab?.[2] ?? "sparkle";
  const logout = () => {
    if (!confirm("Đăng xuất khỏi trang này?")) return;
    // Revoke a Telegram session on the server too (no-op for the admin password / token).
    api("/api/auth/logout", { method: "POST" }).catch(() => {}).finally(() => { token.clear(); setLoggedOut(true); setAuthed(false); go(""); });
  };
  return withPet(
    <div class={`shell ${collapsed ? "nav-collapsed" : ""} ${drawer ? "drawer-open" : ""}`}>
      <div class="scrim" onClick={() => setDrawer(false)} />
      <aside class="sidenav" aria-label="Điều hướng">
        <div class="sidenav-head">
          <div class="brand" onClick={() => go("today")} title="Reze">
            <Logo size={22} />
            <span class="name">Reze</span>
          </div>
          <button class="icon ghost collapse-btn" onClick={toggle} aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"} title={collapsed ? "Mở rộng" : "Thu gọn"}>
            <Icon name="panel" size={15} />
          </button>
          <button class="icon ghost close-btn" onClick={() => setDrawer(false)} aria-label="Đóng menu"><Icon name="x" size={16} /></button>
        </div>
        <div class="sidenav-section-lbl">Không gian</div>
        <nav class="sidenav-list">
          {TABS.map(([k, l, ic]) => (
            <a href={`#${k}`} class={cur === k ? "on" : ""} aria-current={cur === k ? "page" : undefined} title={collapsed ? l : undefined}>
              <Icon name={ic} size={15} /><span class="lbl">{l}</span>
            </a>
          ))}
        </nav>
        {!st.done && <a href="#settings/setup" class="sidenav-setup" title="Kết nối bot"><Icon name="bot" size={15} /><span class="lbl">Kết nối bot</span></a>}
        <SideProfile collapsed={collapsed} onLogout={logout} />
      </aside>
      <div class="main-col">
        <header class="topbar">
          <button class="icon ghost topbar-menu" aria-label="Mở menu" onClick={() => setDrawer(true)}>
            <Icon name="menu" size={17} />
          </button>
          <span class="topbar-root" onClick={() => go("today")}>Reze</span>
          <span class="topbar-sep">/</span>
          <span class="topbar-crumb">
            <Icon name={curIcon} size={14} />
            <span>{title}</span>
          </span>
        </header>
        {/* Banner only when Telegram wiring is actually missing (token / webhook / owner). */}
        {!(st.has?.bot_token && st.has?.owner && st.has?.webhook) && (
          <div class={`setup-banner ${cur === "settings" ? "is-dim" : ""}`}>
            <Icon name="alert" size={15} />
            <span class="grow">Bot Telegram chưa được kết nối. Bạn vẫn dùng web bình thường.</span>
            {cur !== "settings" && (
              <button type="button" onClick={() => go("settings/setup")}>Thiết lập</button>
            )}
          </div>
        )}
        <main class="page">
          {seen("today") && (
            <div class={`page-pane pane-today ${cur === "today" ? "is-active" : ""}`} aria-hidden={cur !== "today"}>
              <div class="page-constrain page-constrain-fill">
                <LazyToday
                  active={cur === "today"}
                  sub={sub}
                  onSub={(s) => go(s ? `today/${s}` : "today")}
                  onGo={go}
                />
              </div>
            </div>
          )}
          {seen("chat") && (
            <div class={`page-pane pane-chat ${cur === "chat" ? "is-active" : ""}`} aria-hidden={cur !== "chat"}>
              <Chat active={cur === "chat"} />
            </div>
          )}
          {seen("notes") && (
            <div class={`page-pane ${cur === "notes" ? "is-active" : ""}`} aria-hidden={cur !== "notes"}>
              <div class="page-constrain"><Notes active={cur === "notes"} onGo={go} /></div>
            </div>
          )}
          {seen("todos") && (
            <div class={`page-pane ${cur === "todos" ? "is-active" : ""}`} aria-hidden={cur !== "todos"}>
              <div class="page-constrain"><Todos active={cur === "todos"} onGo={go} /></div>
            </div>
          )}
          {seen("files") && (
            <div class={`page-pane ${cur === "files" ? "is-active" : ""}`} aria-hidden={cur !== "files"}>
              <div class="page-constrain"><Files active={cur === "files"} /></div>
            </div>
          )}
          {seen("settings") && (
            <div class={`page-pane ${cur === "settings" ? "is-active" : ""}`} aria-hidden={cur !== "settings"}>
              <div class="page-constrain"><Settings st={st} initial={sub} onSetup={refresh} onGo={go} /></div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

/** Owner's Telegram name + photo at the bottom of the sidebar, with the logout button. */
function SideProfile({ collapsed, onLogout }: { collapsed: boolean; onLogout: () => void }) {
  const p = useProfiles();
  const name = p?.user?.name || "Bạn";
  const sub = p?.user?.username ? `@${p.user.username}` : p ? "Chủ sở hữu" : "Đang tải…";
  return (
    <div class="side-profile">
      <a href="#settings/persona" class="who" title={collapsed ? `${name} (${sub})` : "Cá nhân hóa"}>
        <Avatar src={p?.user?.avatar} name={name} size={26} />
        <span class="lbl who-text"><b>{name}</b><small>{sub}</small></span>
      </a>
      <button class="icon ghost logout-btn" onClick={onLogout} title="Đăng xuất" aria-label="Đăng xuất"><Icon name="logout" size={15} /></button>
    </div>
  );
}

/** Lazy-loads the standalone Finance Workspace + Chart.js chunk only when visiting #life wallets/stats. */
function LazyLife({ sub, onSub, onBack }: { sub?: string; onSub: (s: string) => void; onBack: () => void }) {
  const [Comp, setComp] = useState<any>(null);
  useEffect(() => {
    import("./life/LifeWorkspace").then((m) => setComp(() => m.default));
  }, []);
  if (!Comp) return <div class="life-ws flex min-h-screen items-center justify-center text-sm" style="color:var(--muted)">Đang mở không gian Chi tiêu…</div>;
  return <Comp sub={sub} onSub={onSub} onBack={onBack} />;
}

/** Keep the today chunk warm so leaving/returning #today does not flash a loading shell. */
let TodayMod: ((p: { active?: boolean; sub?: string; onSub: (s: string) => void; onGo: (tab: string) => void }) => any) | null = null;
let todayLoad: Promise<void> | null = null;
function ensureToday() {
  if (TodayMod) return Promise.resolve();
  if (!todayLoad) {
    todayLoad = import("./today/TodayWorkspace").then((m) => { TodayMod = m.default; });
  }
  return todayLoad;
}
// Prefetch home chunk while the shell boots.
if (typeof window !== "undefined") ensureToday().catch(() => {});

function LazyToday({ active, sub, onSub, onGo }: {
  active: boolean; sub?: string; onSub: (s: string) => void; onGo: (tab: string) => void;
}) {
  const [Comp, setComp] = useState<any>(() => TodayMod);
  useEffect(() => {
    if (TodayMod) { setComp(() => TodayMod); return; }
    ensureToday().then(() => setComp(() => TodayMod));
  }, []);
  if (!Comp) return <div class="muted" style="padding:40px;text-align:center">Đang mở Hôm nay…</div>;
  return <Comp active={active} sub={sub} onSub={onSub} onGo={onGo} />;
}
