import { Ctx, hasAdmin, isLocalDemo, setS } from "./config";
import { createSession, SESSION_PREFIX, sessionValid } from "./login";
import { json, now, randomToken, safeEq, sha256 } from "./utils";

export const DEMO_TOKEN = "demo_local";

const WINDOW = 15 * 60;
const MAX_FAILS = 10;
/** Most iterations Workers allows for PBKDF2. */
const ITERATIONS = 100_000;

/** Hashes of secrets this isolate has already checked, so an app that sends the password every time stays fast. */
const verified = new Map<string, string>();

/** One home or phone gets one counter: an IPv6 customer owns a whole /64. */
function clientKey(req: Request): string {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
}

async function pbkdf2(password: string, salt: string, iterations: number): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeAdminHash(password: string): Promise<string> {
  const salt = randomToken(16);
  return `pbkdf2:${ITERATIONS}:${salt}:${await pbkdf2(password, salt, ITERATIONS)}`;
}

/** ADMIN_TOKEN (env) or the admin password from the setup wizard (hash in D1; the old SHA-256 form is upgraded on use). */
async function secretMatches(c: Ctx, secret: string): Promise<boolean> {
  const envTok = (c.env.ADMIN_TOKEN ?? "").trim();
  if (envTok && safeEq(secret, envTok)) return true;
  const stored = c.s.admin_hash;
  if (!stored) return false;
  if (stored.startsWith("pbkdf2:")) {
    const [, n, salt, hex] = stored.split(":");
    return safeEq(await pbkdf2(secret, salt, Number(n)), hex);
  }
  const [salt, hex] = stored.split(":");
  if (!salt || !hex || !safeEq(await sha256(salt + secret), hex)) return false;
  await setS(c, "admin_hash", await makeAdminHash(secret)).catch((e) => console.error("hash upgrade", e));
  return true;
}

export type AuthResult = "ok" | "no" | "blocked";

/** Check the password / ADMIN_TOKEN, refusing an address after too many wrong tries. */
async function checkSecret(req: Request, c: Ctx, secret: string): Promise<AuthResult> {
  const mark = `${c.env.ADMIN_TOKEN ?? ""}|${c.s.admin_hash ?? ""}`;
  const id = await sha256(secret);
  if (verified.get(id) === mark) return "ok";

  const ip = clientKey(req);
  const t = now();
  // Without the table (migration not applied yet) the check still works, only the limit is off.
  const row = await c.env.DB.prepare("SELECT n FROM auth_attempts WHERE ip=? AND since>?").bind(ip, t - WINDOW)
    .first<{ n: number }>().catch(() => null);
  if ((row?.n ?? 0) >= MAX_FAILS) return "blocked";

  if (await secretMatches(c, secret)) {
    if (verified.size > 20) verified.clear();
    verified.set(id, `${c.env.ADMIN_TOKEN ?? ""}|${c.s.admin_hash ?? ""}`);
    if (row) await c.env.DB.prepare("DELETE FROM auth_attempts WHERE ip=?").bind(ip).run().catch(() => {});
    return "ok";
  }
  await c.env.DB.prepare(
    `INSERT INTO auth_attempts(ip,n,since) VALUES(?1,1,?2)
     ON CONFLICT(ip) DO UPDATE SET n=CASE WHEN since>?3 THEN n+1 ELSE 1 END, since=CASE WHEN since>?3 THEN since ELSE ?2 END`,
  ).bind(ip, t, t - WINDOW).run().catch(() => {});
  return "no";
}

/**
 * Bearer token: a web session (`s_…`, see login.ts), ADMIN_TOKEN / the admin password (used by the desktop app),
 * or DEMO_TOKEN when LOCAL_DEMO=1 on localhost.
 */
export async function authed(req: Request, c: Ctx): Promise<AuthResult> {
  const h = req.headers.get("authorization") ?? "";
  // Header only: a ?token= query param would leak into logs, history and Referer.
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) return "no";
  if (isLocalDemo(req, c) && safeEq(token, DEMO_TOKEN)) return "ok";
  // An expired session or an old demo token is not a password guess.
  if (c.dbOk && token.startsWith(SESSION_PREFIX) && (await sessionValid(c, token).catch(() => false))) return "ok";
  if ((token.startsWith(SESSION_PREFIX) && token.length === SESSION_PREFIX.length + 40) || token === DEMO_TOKEN) return "no";
  return checkSecret(req, c, token);
}

export const blockedResponse = () => json({ error: "Sai quá nhiều lần, thử lại sau 15 phút" }, 429);

/** `POST /api/auth/password`: trade the password for a session, so the browser never keeps the password. */
export async function passwordLogin(req: Request, c: Ctx): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { password?: string };
  const pw = String(b.password ?? "").trim();
  if (!pw) return json({ error: "Nhập mật khẩu" }, 400);
  const r = await checkSecret(req, c, pw);
  if (r === "blocked") return blockedResponse();
  if (r === "no") return json({ error: "Sai mật khẩu, vui lòng thử lại." }, 403);
  return json({ ok: true, token: await createSession(c, req.headers.get("user-agent") ?? "", req.headers.get("cf-connecting-ip") ?? "") });
}

export { hasAdmin };
