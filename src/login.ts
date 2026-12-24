// Telegram login for the web UI.
//
// 1. The browser calls POST /api/auth/tg/start -> { id, secret, code, link }. The link / QR is
//    https://t.me/<bot>?start=login_<id>; the secret never leaves the browser.
// 2. The owner opens the link (or the browser asks us to push the request straight to the bot).
//    The bot shows device, IP, place and the 4-digit code with Confirm / Deny buttons.
// 3. The browser polls POST /api/auth/tg/poll { id, secret }; once confirmed it receives a
//    one-time session token (stored hashed in `sessions`, valid SESSION_DAYS).
//
// Only the owner's private chat can confirm (bot.ts drops everything else), the code lets the owner
// check the request is the one on their own screen, and requests expire after REQ_TTL seconds.

import { botToken, Ctx, isDemoAutoLogin, isLocalDemo, ownerId, setS, tzOffset } from "./config";
import { InlineKeyboard, sendTgText, tg } from "./telegram";
import { fmtLocal } from "./timeutil";
import { json, now, randomToken, safeEq, sha256 } from "./utils";

const REQ_TTL = 300;
const SESSION_DAYS = 30;
/** Requests one address / everyone may create in 10 minutes. Per address, so a stranger can't lock the owner out. */
const MAX_REQ_IP = 15;
const MAX_REQ_ALL = 300;
/** Pushes to Telegram: this one is a notification to the owner, so keep it tight. */
const PUSH_GAP = 20;
const MAX_PUSH_HOUR = 10;
export const SESSION_PREFIX = "s_";

type Req = {
  id: string; poll_hash: string; code: string; ua: string; ip: string; place: string;
  status: string; pushed: number; created: number;
};

export const tgLoginAvailable = (c: Ctx) => Boolean(botToken(c) && /^\d{5,}$/.test(ownerId(c)));

async function botUsername(c: Ctx): Promise<string> {
  if (c.s.bot_username) return c.s.bot_username;
  const me = await tg(c, "getMe");
  const u = me.ok ? String(me.result.username ?? "") : "";
  if (u) await setS(c, "bot_username", u);
  return u;
}

/** "Chrome · Windows" from a User-Agent. */
export function deviceLabel(ua: string): string {
  const b = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Trình duyệt";
  const o = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS"
    : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return o ? `${b} · ${o}` : b;
}

const linkFor = (user: string, id: string) => `https://t.me/${user}?start=login_${id}`;
const expired = (r: Req) => now() - r.created > REQ_TTL;

async function getReq(c: Ctx, id: string): Promise<Req | null> {
  if (!/^[A-Za-z0-9]{16,40}$/.test(id)) return null;
  return c.env.DB.prepare("SELECT * FROM login_requests WHERE id=?").bind(id).first<Req>();
}

/** Send the Confirm / Deny prompt for request `r` to the owner. */
export async function sendLoginPrompt(c: Ctx, r: Req) {
  const owner = ownerId(c);
  const text = [
    "Yêu cầu đăng nhập trang web",
    `Mã: ${r.code} (phải trùng mã đang hiện trên màn hình)`,
    `Thiết bị: ${deviceLabel(r.ua)}`,
    `IP: ${r.ip || "?"}${r.place ? ` · ${r.place}` : ""}`,
    `Lúc: ${fmtLocal(r.created, tzOffset(c))}`,
    "",
    "Chỉ bấm Xác nhận nếu chính bạn vừa yêu cầu. Hết hạn sau 5 phút.",
  ].join("\n");
  const kb: InlineKeyboard = [[
    { text: "Xác nhận", callback_data: `l:a:${r.id}` },
    { text: "Từ chối", callback_data: `l:r:${r.id}` },
  ]];
  await sendTgText(c, owner, text, "system", kb);
  await c.env.DB.prepare("UPDATE login_requests SET pushed=? WHERE id=?").bind(now(), r.id).run();
}

/** `/start login_<id>` from the owner (they opened the link or scanned the QR). */
export async function handleLoginStart(c: Ctx, id: string) {
  const r = await getReq(c, id);
  if (!r || r.status !== "pending" || expired(r)) {
    await sendTgText(c, ownerId(c), "Link đăng nhập đã hết hạn hoặc đã dùng. Tải lại trang đăng nhập để lấy mã mới.", "system");
    return;
  }
  await sendLoginPrompt(c, r);
}

/** Inline buttons `l:<a|r>:<id>`. Returns the toast text. */
export async function handleLoginCallback(c: Ctx, act: string, id: string, msg?: { chat_id: number; message_id: number }) {
  const r = await getReq(c, id);
  let toast: string;
  let line: string;
  if (!r || expired(r)) {
    toast = "Yêu cầu đã hết hạn";
    line = "Yêu cầu đăng nhập đã hết hạn.";
  } else if (r.status !== "pending") {
    toast = "Yêu cầu này đã được xử lý";
    line = r.status === "denied" ? "Đã từ chối yêu cầu đăng nhập." : `Đã cho phép đăng nhập · ${deviceLabel(r.ua)}`;
  } else if (act === "a") {
    await c.env.DB.prepare("UPDATE login_requests SET status='approved' WHERE id=? AND status='pending'").bind(id).run();
    toast = "Đã xác nhận";
    line = `Đã cho phép đăng nhập · ${deviceLabel(r.ua)} · ${r.ip || "?"}\nKhông phải bạn? Nhắn /logout để đăng xuất mọi thiết bị.`;
  } else {
    await c.env.DB.prepare("UPDATE login_requests SET status='denied' WHERE id=? AND status='pending'").bind(id).run();
    toast = "Đã từ chối";
    line = "Đã từ chối yêu cầu đăng nhập.";
  }
  if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line }).catch(() => {});
  return toast;
}

/** Bot `/logout`: revoke every web session. */
export async function revokeSessions(c: Ctx): Promise<number> {
  const r = await c.env.DB.prepare("DELETE FROM sessions").run();
  return r.meta.changes ?? 0;
}

/** New web session; only its hash is stored. */
export async function createSession(c: Ctx, ua: string, ip: string): Promise<string> {
  const token = SESSION_PREFIX + randomToken(40);
  const t = now();
  await c.env.DB.prepare("INSERT INTO sessions(token_hash,label,created,last_used,expires) VALUES(?,?,?,?,?)")
    .bind(await sha256(token), `${deviceLabel(ua)} · ${ip}`.slice(0, 120), t, t, t + SESSION_DAYS * 86400).run();
  return token;
}

/** Is `token` a live session? Refreshes last_used at most hourly. */
export async function sessionValid(c: Ctx, token: string): Promise<boolean> {
  if (!token.startsWith(SESSION_PREFIX)) return false;
  const h = await sha256(token);
  const s = await c.env.DB.prepare("SELECT last_used,expires FROM sessions WHERE token_hash=?")
    .bind(h).first<{ last_used: number; expires: number }>();
  if (!s || s.expires < now()) return false;
  if (now() - s.last_used > 3600) {
    await c.env.DB.prepare("UPDATE sessions SET last_used=? WHERE token_hash=?").bind(now(), h).run();
  }
  return true;
}

/** Public `/api/auth/*` routes (logout checks the bearer itself). */
export async function authApi(req: Request, c: Ctx, url: URL): Promise<Response> {
  const p = url.pathname;
  const db = c.env.DB;

  if (p === "/api/auth/methods" && req.method === "GET") {
    return json({
      telegram: tgLoginAvailable(c),
      demo: isLocalDemo(req, c),
      demo_auto: isDemoAutoLogin(req, c),
    });
  }

  if (p === "/api/auth/demo" && req.method === "POST") {
    if (!isLocalDemo(req, c)) return json({ error: "Chỉ khả dụng khi chạy local demo" }, 403);
    return json({ ok: true, token: "demo_local" });
  }

  if (p === "/api/auth/tg/start" && req.method === "POST") {
    if (!tgLoginAvailable(c)) return json({ error: "Bot Telegram chưa được liên kết" }, 400);
    const b = (await req.json().catch(() => ({}))) as { push?: boolean };
    const t = now();
    await db.prepare("DELETE FROM login_requests WHERE created < ?").bind(t - 86400).run();
    const from = req.headers.get("cf-connecting-ip") ?? "";
    const recent = await db.prepare("SELECT COUNT(*) n, COALESCE(SUM(ip=?),0) mine FROM login_requests WHERE created > ?")
      .bind(from, t - 600).first<{ n: number; mine: number }>();
    if ((recent?.mine ?? 0) >= MAX_REQ_IP || (recent?.n ?? 0) >= MAX_REQ_ALL) return json({ error: "Quá nhiều yêu cầu, thử lại sau ít phút" }, 429);
    if (b.push) {
      const p = await pushAllowed(c, t);
      if (p) return json({ error: p }, 429);
    }
    const user = await botUsername(c);
    if (!user) return json({ error: "Không đọc được tên bot" }, 502);

    const id = randomToken(24).replace(/[^A-Za-z0-9]/g, "x");
    const secret = randomToken(40);
    const code = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));
    const cf = (req as any).cf ?? {};
    const place = [cf.city, cf.country].filter(Boolean).join(", ");
    const r: Req = {
      id, poll_hash: await sha256(secret), code, ua: (req.headers.get("user-agent") ?? "").slice(0, 300),
      ip: req.headers.get("cf-connecting-ip") ?? "", place, status: "pending", pushed: 0, created: t,
    };
    await db.prepare("INSERT INTO login_requests(id,poll_hash,code,ua,ip,place,status,pushed,created) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(r.id, r.poll_hash, r.code, r.ua, r.ip, r.place, r.status, 0, r.created).run();
    if (b.push) await sendLoginPrompt(c, r);
    return json({ id, secret, code, link: linkFor(user, id), expires_in: REQ_TTL, pushed: Boolean(b.push) });
  }

  if (p === "/api/auth/tg/push" && req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { id?: string; secret?: string };
    const r = await checkOwnReq(c, b.id, b.secret);
    if (!r) return json({ error: "Yêu cầu không hợp lệ" }, 400);
    if (r.status !== "pending" || expired(r)) return json({ error: "Mã đã hết hạn, tạo mã mới" }, 410);
    const why = await pushAllowed(c, now());
    if (why) return json({ error: why }, 429);
    await sendLoginPrompt(c, r);
    return json({ ok: true });
  }

  if (p === "/api/auth/tg/poll" && req.method === "POST") {
    const b = (await req.json().catch(() => ({}))) as { id?: string; secret?: string };
    const r = await checkOwnReq(c, b.id, b.secret);
    if (!r) return json({ status: "invalid" });
    if (r.status === "denied") return json({ status: "denied" });
    if (r.status === "done") return json({ status: "used" });
    if (expired(r) && r.status === "pending") return json({ status: "expired" });
    if (r.status !== "approved") return json({ status: "pending" });
    // Hand out the session exactly once.
    const done = await db.prepare("UPDATE login_requests SET status='done' WHERE id=? AND status='approved'").bind(r.id).run();
    if (!done.meta.changes) return json({ status: "used" });
    return json({ status: "ok", token: await createSession(c, r.ua, r.ip) });
  }

  if (p === "/api/auth/logout" && req.method === "POST") {
    const h = req.headers.get("authorization") ?? "";
    const tok = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (tok.startsWith(SESSION_PREFIX)) await db.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(tok)).run();
    return json({ ok: true });
  }

  return json({ error: "not found" }, 404);
}

async function checkOwnReq(c: Ctx, id?: string, secret?: string): Promise<Req | null> {
  if (!id || !secret) return null;
  const r = await getReq(c, id);
  if (!r) return null;
  return safeEq(await sha256(secret), r.poll_hash) ? r : null;
}

/** Why a push to Telegram is refused right now, or null. */
async function pushAllowed(c: Ctx, t: number): Promise<string | null> {
  const s = await c.env.DB.prepare("SELECT MAX(pushed) last, SUM(CASE WHEN pushed > ? THEN 1 ELSE 0 END) n FROM login_requests")
    .bind(t - 3600).first<{ last: number | null; n: number | null }>();
  if (s?.last && t - s.last < PUSH_GAP) return `Vừa gửi yêu cầu, chờ ${PUSH_GAP - (t - s.last)} giây`;
  if ((s?.n ?? 0) >= MAX_PUSH_HOUR) return "Đã gửi quá nhiều yêu cầu trong 1 giờ, hãy quét QR hoặc mở link";
  return null;
}
