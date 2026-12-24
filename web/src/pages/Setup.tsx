import { useEffect, useState } from "preact/hooks";
import { api, token } from "../api";
import { Icon, Logo } from "../Icon";

export type SetupState = {
  mode: "it" | "nonit" | "";
  done: boolean;
  has_admin: boolean;
  step: number;
  steps: number;
  env: { bot_token: boolean; owner: boolean; admin: boolean; webhook_secret: boolean };
  has: { bot_token: boolean; owner: boolean; webhook: boolean };
  db_ok: boolean;
};

type Check = { id: string; label: string; ok: boolean | null; detail: string };

/** IT mode: setup is done by following GUIDE.md; this page only verifies the result. */
export function ItCheck({ onFinish }: { onFinish?: () => void }) {
  const [res, setRes] = useState<{ checks: Check[]; all_ok: boolean } | null>(null);
  const [err, setErr] = useState("");
  const run = () => { setRes(null); api("/api/setup/check").then(setRes).catch((e) => setErr(e.message)); };
  useEffect(run, []);
  return (
    <div>
      <div class="card">
        <div class="row"><h3 class="grow" style="margin:0">Kiểm tra khởi tạo</h3><button onClick={run}><Icon name="reset" size={16} /> Kiểm tra lại</button></div>
        {err && <div class="err">{err}</div>}
        {!res && !err && <p class="muted">Đang kiểm tra…</p>}
        {res?.checks.map((c) => (
          <div class="check">
            <span class={`dot ${c.ok === null ? "" : c.ok ? "ok" : "bad"}`}>
              {c.ok === null ? <Icon name="clock" size={14} /> : c.ok ? <Icon name="check" size={14} /> : <Icon name="x" size={14} />}
            </span>
            <div><b>{c.label}</b><div class="muted">{c.detail}</div></div>
          </div>
        ))}
        {onFinish && res && (
          <p style="margin:16px 0 0"><button class="primary" disabled={!res.all_ok} onClick={onFinish}>Hoàn tất khởi tạo</button>
            {!res.all_ok && <span class="muted"> Cần xử lý các mục chưa đạt trước.</span>}</p>
        )}
      </div>
    </div>
  );
}

const Steps = ({ n, total }: { n: number; total: number }) => (
  <div class="steps">{Array.from({ length: total }, (_, i) => <i class={i < n ? "on" : ""} />)}</div>
);

/** Bot connection wizard (BOT_TOKEN, webhook, owner, personalize). Runs inside Settings after login. */
export function BotWizard({ st, onChange }: { st: SetupState; onChange: () => void }) {
  const step = !st.has.bot_token ? 1 : !st.has.webhook ? 2 : !st.has.owner ? 3 : 4;
  const [v, setV] = useState({ tok: "", name: "", user: "", tz: "7" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [bot, setBot] = useState("");
  const set = (k: keyof typeof v) => (e: Event) => setV({ ...v, [k]: (e.target as HTMLInputElement).value });
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr("");
    try { await f(); await onChange(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  // Step 3: poll until the owner has sent /start to the bot
  useEffect(() => {
    if (step !== 3) return;
    const t = setInterval(onChange, 3000);
    return () => clearInterval(t);
  }, [step]);

  return (
    <div class="card">
      <Steps n={step} total={4} />
      {step === 1 && (<>
        <div class="step-label">Bước 1 / 4</div><h3>Dán BOT_TOKEN</h3>
        <ol class="muted" style="padding-left:20px;margin:6px 0 12px">
          <li>Mở Telegram, chat với <b>@BotFather</b>.</li>
          <li>Gửi <code>/newbot</code>, đặt tên và username (kết thúc bằng <code>bot</code>).</li>
          <li>Sao chép token dạng <code>123456:ABC-DEF…</code> và dán vào ô dưới.</li>
        </ol>
        <input type="password" value={v.tok} placeholder="123456:ABC…" onInput={set("tok")} />
        <p style="margin:16px 0 0"><button class="primary" disabled={busy || !v.tok.trim()}
          onClick={() => run(async () => { const r = await api("/api/setup/token", { method: "POST", json: { token: v.tok } }); setBot(r.bot.username); })}>Kiểm tra và lưu</button></p>
      </>)}
      {step === 2 && (<>
        <div class="step-label">Bước 2 / 4</div><h3>Kết nối webhook</h3>
        <p class="muted">Worker sẽ tự tạo mã bí mật và báo cho Telegram gửi tin về <code>{location.origin}</code>.</p>
        <p style="margin:16px 0 0"><button class="primary" disabled={busy} onClick={() => run(async () => { await api("/api/setup/webhook", { method: "POST" }); })}>Đăng ký webhook</button></p>
      </>)}
      {step === 3 && (<>
        <div class="step-label">Bước 3 / 4</div><h3>Liên kết tài khoản của bạn</h3>
        <p>Mở bot{bot ? <> <b>@{bot}</b></> : ""} trên Telegram và gửi <code>/start</code>.</p>
        <p class="muted">Tài khoản gửi <code>/start</code> đầu tiên sẽ là owner duy nhất. Bot bỏ qua mọi người khác. Trang này tự cập nhật…</p>
      </>)}
      {step === 4 && (<>
        <div class="step-label">Bước 4 / 4</div><h3>Cá nhân hóa (có thể bỏ qua)</h3>
        <label>Tên của bạn</label><input value={v.user} onInput={set("user")} />
        <label>Tên bot</label><input value={v.name} onInput={set("name")} />
        <label>Múi giờ (UTC+)</label><input type="number" min="-12" max="14" value={v.tz} onInput={set("tz")} />
        <p style="margin:16px 0 0"><button class="primary" disabled={busy} onClick={() => run(async () => {
          await api("/api/settings", { method: "PUT", json: { user_name: v.user, bot_name: v.name, timezone: v.tz } });
          await api("/api/setup/finish", { method: "POST" });
        })}>Hoàn tất</button></p>
      </>)}
      {err && <div class="err">{err}</div>}
    </div>
  );
}

/** First run: only create the admin password, then go straight into the app. */
export function Setup({ st, onChange }: { st: SetupState; onChange: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  if (!st.db_ok) return <div class="center"><div class="card auth-card"><h2>Chưa có bảng D1</h2><p>Chạy <code>pnpm db:remote</code> rồi tải lại trang.</p></div></div>;

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      await api("/api/setup/admin", { method: "POST", json: { password: pw } });
      token.set((await api<{ token: string }>("/api/auth/password", { method: "POST", json: { password: pw } })).token);
      await onChange();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const short = pw.length > 0 && pw.length < 10;
  const mismatch = pw2.length > 0 && pw !== pw2;
  return (
    <div class="center">
      <div class="hero"><Logo size={56} /><h1>Chào mừng bạn</h1><p>Tạo mật khẩu để bảo vệ không gian của bạn</p></div>
      <form class="card auth-card" onSubmit={submit}>
        <label style="margin-top:0">Mật khẩu (tối thiểu 10 ký tự)</label>
        <div class="field-icon"><Icon name="lock" /><input type="password" autoFocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></div>
        <label>Nhập lại mật khẩu</label>
        <div class="field-icon"><Icon name="lock" /><input type="password" value={pw2} onInput={(e) => setPw2((e.target as HTMLInputElement).value)} /></div>
        {short && <div class="muted" style="margin-top:6px">Còn thiếu {10 - pw.length} ký tự.</div>}
        {mismatch && <div class="muted" style="margin-top:6px">Hai mật khẩu chưa khớp.</div>}
        {err && <div class="err">{err}</div>}
        <p style="margin:18px 0 0"><button class="primary" style="width:100%" disabled={busy || pw.length < 10 || pw !== pw2}>{busy ? "Đang lưu…" : "Tạo mật khẩu và vào"}</button></p>
        <p class="muted" style="margin:14px 0 0">Kết nối bot Telegram làm sau trong Cài đặt. Đã đặt <code>ADMIN_TOKEN</code> trong env? Tải lại trang để đăng nhập.</p>
      </form>
    </div>
  );
}
