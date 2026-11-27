import { useEffect, useState } from "preact/hooks";
import { api, token, useHash } from "./api";
import { Icon, IconName, Logo } from "./Icon";
import { Board } from "./pages/Board";
import { Chat } from "./pages/Chat";
import { Files } from "./pages/Files";
import { Journal } from "./pages/Journal";
import { Notes } from "./pages/Notes";
import { Settings } from "./pages/Settings";
import { Setup, SetupState } from "./pages/Setup";
import { TgLogin } from "./pages/TgLogin";
import { Todos } from "./pages/Todos";
import { Avatar, useProfiles } from "./profile";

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
    token.set(pw.trim());
    try { await api("/api/settings"); onOk(); }
    catch (x) { token.clear(); setErr((x as Error).message === "unauthorized" ? "Sai mật khẩu, vui lòng thử lại." : (x as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div class={`auth-screen ${tgOk && !usePw ? "auth-wide" : ""}`}>
      <div class="hero">
        <Logo size={48} />
        <h1>Không Gian Cá Nhân Reze</h1>
        <p>Đăng nhập để mở không gian làm việc cùng Reze</p>
      </div>
      {tgOk && !usePw && (
        <div class="sticky-note note-ivory auth-card">
          <label style="margin-top:0">Đăng nhập bằng Telegram</label>
          <TgLogin onOk={onOk} />
        </div>
      )}
      {tgOk === null ? null : tgOk && !usePw ? (
        <div class="auth-actions">
          {demoOk && (
            <button type="button" class="demo-btn" disabled={busy} onClick={enterDemo}>
              <Icon name="sparkle" size={16} /> {busy ? "Đang vào…" : "Vào chế độ dùng thử"}
            </button>
          )}
          <a href="#" onClick={(e) => { e.preventDefault(); setUsePw(true); }}>Đăng nhập bằng mật khẩu</a>
        </div>
      ) : (
        <>
          <form class="sticky-note note-ivory auth-card" onSubmit={submit}>
            <label style="margin-top:0">Mật khẩu đăng nhập</label>
            <div class="field-icon">
              <Icon name="lock" />
              <input type="password" autoFocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} placeholder="Nhập mật khẩu của bạn" />
            </div>
            {err && <div class="err">{err}</div>}
            <p style="margin:16px 0 0"><button class="primary" style="width:100%" disabled={!pw.trim() || busy}>{busy ? "Đang kiểm tra…" : "Đăng nhập"}</button></p>
          </form>
          <div class="auth-actions">
            {demoOk && (
              <button type="button" class="demo-btn" disabled={busy} onClick={enterDemo}>
                <Icon name="sparkle" size={16} /> {busy ? "Đang vào…" : "Vào chế độ dùng thử"}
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
  ["board", "Bảng AI", "board"],
  ["chat", "Trò chuyện", "chat"],
  ["journal", "Nhật ký", "book"],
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

  const refresh = async () => {
    const s = await api<SetupState>("/api/setup/state");
    setSt(s);
    if (!token.get()) { setAuthed(false); return; }
    try { await api("/api/settings"); setAuthed(true); } catch { setAuthed(false); }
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
  // Legacy #life overview/expenses → today/spend; wallets/stats keep dedicated shell
  useEffect(() => {
    if (cur === "life" && sub !== "wallets" && sub !== "stats") go("today/spend");
  }, [cur, sub]);
  const toggle = () => setCollapsed((c) => { try { localStorage.setItem(NAV_KEY, c ? "0" : "1"); } catch {} return !c; });

  if (!st || authed === null) return <div class="center"><div class="hero"><Logo size={56} /><p style="margin-top:14px">Đang tải…</p></div></div>;
  if ((st as any).error) return <div class="center"><div class="err">Không kết nối được Worker.</div></div>;

  // First run only asks for an admin password; bot setup lives in Settings and never blocks the app.
  if (!st.has_admin) return <Setup st={st} onChange={refresh} />;
  if (!authed) return <Login onOk={() => { setLoggedOut(false); refresh(); }} loggedOut={loggedOut} />;

  if (cur === "life" && (sub === "wallets" || sub === "stats")) {
    return <LazyLife sub={sub} onSub={(s) => go(`life/${s}`)} onBack={() => go("today/spend")} />;
  }
  if (cur === "life") {
    return <div class="muted" style="padding:40px;text-align:center">Đang chuyển tới Hôm nay…</div>;
  }

  const title = TABS.find(([k]) => k === cur)?.[1] ?? "";
  const logout = () => {
    if (!confirm("Đăng xuất khỏi trang này?")) return;
    // Revoke a Telegram session on the server too (no-op for the admin password / token).
    api("/api/auth/logout", { method: "POST" }).catch(() => {}).finally(() => { token.clear(); setLoggedOut(true); setAuthed(false); go(""); });
  };
  return (
    <div class={`shell ${collapsed ? "nav-collapsed" : ""} ${drawer ? "drawer-open" : ""}`}>
      <div class="scrim" onClick={() => setDrawer(false)} />
      <aside class="sidenav" aria-label="Điều hướng">
        <div class="sidenav-head">
          <div class="brand" onClick={() => go("today")} title="Reze">
            <Logo size={34} />
            <span class="name">Reze</span>
          </div>
          <button class="icon ghost collapse-btn" onClick={toggle} aria-label={collapsed ? "Mở rộng thanh bên" : "Thu gọn thanh bên"} title={collapsed ? "Mở rộng" : "Thu gọn"}>
            <Icon name="panel" size={18} />
          </button>
          <button class="icon ghost close-btn" onClick={() => setDrawer(false)} aria-label="Đóng menu"><Icon name="x" size={20} /></button>
        </div>
        <nav class="sidenav-list">
          {TABS.map(([k, l, ic]) => (
            <a href={`#${k}`} class={cur === k ? "on" : ""} aria-current={cur === k ? "page" : undefined} title={collapsed ? l : undefined}>
              <Icon name={ic} size={19} /><span class="lbl">{l}</span>
            </a>
          ))}
        </nav>
        {!st.done && <a href="#settings/setup" class="sidenav-setup" title="Kết nối bot"><Icon name="bot" size={18} /><span class="lbl">Kết nối bot</span></a>}
        <SideProfile collapsed={collapsed} onLogout={logout} />
      </aside>
      <header class="mobilebar">
        <button class="icon ghost" aria-label="Mở menu" onClick={() => setDrawer(true)}><Icon name="menu" size={22} /></button>
        <div class="brand" onClick={() => go("today")}><Logo size={30} /><span class="name">Reze</span></div>
        <span class="mobile-title">{title}</span>
      </header>
      <div class="main-col">
        {!st.done && cur !== "settings" && (
          <div class="setup-banner">
            <Icon name="alert" size={18} />
            <span class="grow">Bot Telegram chưa được kết nối. Bạn vẫn dùng web bình thường.</span>
            <button onClick={() => go("settings/setup")}>Thiết lập</button>
          </div>
        )}
        <main class={`page ${cur === "chat" ? "page-chat" : ""} ${cur === "today" ? "page-today" : ""}`} key={cur}>
          {cur === "today" && (
            <LazyToday
              sub={sub}
              onSub={(s) => go(s ? `today/${s}` : "today")}
              onGo={go}
            />
          )}
          {cur === "board" && <Board onGo={go} />}
          {cur === "chat" && <Chat />}
          {cur === "journal" && <Journal onGo={go} />}
          {cur === "notes" && <Notes onGo={go} />}
          {cur === "todos" && <Todos onGo={go} />}
          {cur === "files" && <Files />}
          {cur === "settings" && <Settings st={st} initial={sub} onSetup={refresh} />}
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
        <Avatar src={p?.user?.avatar} name={name} size={36} />
        <span class="lbl who-text"><b>{name}</b><small>{sub}</small></span>
      </a>
      <button class="icon ghost logout-btn" onClick={onLogout} title="Đăng xuất" aria-label="Đăng xuất"><Icon name="logout" size={18} /></button>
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

function LazyToday({ sub, onSub, onGo }: { sub?: string; onSub: (s: string) => void; onGo: (tab: string) => void }) {
  const [Comp, setComp] = useState<any>(null);
  useEffect(() => {
    import("./today/TodayWorkspace").then((m) => setComp(() => m.default));
  }, []);
  if (!Comp) return <div class="muted" style="padding:40px;text-align:center">Đang mở Hôm nay…</div>;
  return <Comp sub={sub} onSub={onSub} onGo={onGo} />;
}
