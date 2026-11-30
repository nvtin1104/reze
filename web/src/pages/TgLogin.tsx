import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, token } from "../api";
import { Icon } from "../Icon";
import { qrMatrix, qrPath } from "../qr";

type Req = { id: string; secret: string; code: string; link: string; expires_in: number };
type Phase = "loading" | "wait" | "expired" | "denied" | "error";

/** Log in by confirming in the owner's Telegram: scan the QR, open the link, or push a prompt to the bot. */
export function TgLogin({ onOk }: { onOk: () => void }) {
  const [req, setReq] = useState<Req | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [pushing, setPushing] = useState(false);
  const [left, setLeft] = useState(0);
  const until = useRef(0);

  const start = async (push = false) => {
    setPhase("loading"); setErr(""); setNote("");
    try {
      const r = await api<Req>("/api/auth/tg/start", { method: "POST", json: { push } });
      until.current = Date.now() + r.expires_in * 1000;
      setReq(r); setLeft(r.expires_in); setPhase("wait");
      if (push) setNote("Đã gửi tới Telegram - mở bot và bấm Xác nhận.");
    } catch (e) {
      setErr((e as Error).message); setPhase("error");
    }
  };
  useEffect(() => { start(); }, []);

  // Poll for the owner's answer and tick the countdown.
  useEffect(() => {
    if (phase !== "wait" || !req) return;
    let stop = false;
    const tick = async () => {
      const s = Math.max(0, Math.round((until.current - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) { setPhase("expired"); return; }
      try {
        const r = await api<{ status: string; token?: string }>("/api/auth/tg/poll", { method: "POST", json: { id: req.id, secret: req.secret } });
        if (stop) return;
        if (r.status === "ok" && r.token) { token.set(r.token); onOk(); }
        else if (r.status === "denied") setPhase("denied");
        else if (r.status !== "pending") setPhase("expired");
      } catch { /* transient network error: keep polling */ }
    };
    const t = setInterval(tick, 2000);
    const onVis = () => { if (!document.hidden) tick(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [phase, req]);

  const push = async () => {
    if (!req) return;
    setPushing(true); setErr(""); setNote("");
    try {
      await api("/api/auth/tg/push", { method: "POST", json: { id: req.id, secret: req.secret } });
      setNote("Đã gửi tới Telegram - mở bot và bấm Xác nhận.");
    } catch (e) { setErr((e as Error).message); }
    finally { setPushing(false); }
  };

  const qr = useMemo(() => {
    if (!req) return null;
    try { const m = qrMatrix(req.link); return { n: m.length + 8, d: qrPath(m) }; } catch { return null; }
  }, [req?.link]);

  if (phase === "loading") return <p class="muted" style="text-align:center">Đang tạo mã đăng nhập…</p>;
  if (phase === "error") {
    return (
      <div>
        <div class="err">{err || "Không tạo được mã đăng nhập"}</div>
        <button style="width:100%" onClick={() => start()}><Icon name="reset" /> Thử lại</button>
      </div>
    );
  }
  if (phase === "expired" || phase === "denied") {
    return (
      <div style="text-align:center">
        <p class="muted">{phase === "denied" ? "Yêu cầu đã bị từ chối trên Telegram." : "Mã đăng nhập đã hết hạn."}</p>
        <button class="primary" style="width:100%" onClick={() => start()}><Icon name="reset" /> Tạo mã mới</button>
      </div>
    );
  }

  const mm = Math.floor(left / 60), ss = String(left % 60).padStart(2, "0");
  return (
    <div class="tg-login">
      <div class="tg-qr-col">
        {qr && (
          <a class="qr-box" href={req!.link} target="_blank" rel="noopener" title="Quét bằng camera điện thoại">
            <svg viewBox={`0 0 ${qr.n} ${qr.n}`} role="img" aria-label="Mã QR đăng nhập Telegram" shape-rendering="crispEdges">
              <rect width={qr.n} height={qr.n} fill="#fff" />
              <path d={qr.d} fill="#1d2a18" />
            </svg>
          </a>
        )}
        <div class="tg-code">Mã xác nhận <b>{req!.code}</b></div>
      </div>
      <div class="tg-info-col">
        <ol class="tg-steps">
          <li>Quét QR bằng điện thoại, hoặc bấm <b>Mở Telegram</b></li>
          <li>Kiểm tra mã trong tin của bot trùng với mã trên</li>
          <li>Bấm <b>Xác nhận</b> - trang này tự đăng nhập</li>
        </ol>
        <div class="row tg-actions">
          <a class="btn primary grow" href={req!.link} target="_blank" rel="noopener"><Icon name="send" /> Mở Telegram</a>
          <button class="grow" onClick={push} disabled={pushing}><Icon name="bot" /> {pushing ? "Đang gửi…" : "Gửi yêu cầu tới bot"}</button>
        </div>
        {note && <p class="ok-note">{note}</p>}
        {err && <div class="err">{err}</div>}
        <p class="muted tg-expiry">Hết hạn sau {mm}:{ss} · chỉ tài khoản Telegram chủ bot xác nhận được</p>
      </div>
    </div>
  );
}
