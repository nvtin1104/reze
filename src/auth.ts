import { Ctx, hasAdmin, isLocalDemo } from "./config";
import { sessionValid } from "./login";
import { randomToken, safeEq, sha256 } from "./utils";

export const DEMO_TOKEN = "demo_local";

/**
 * Bearer token == ADMIN_TOKEN (env), the admin password created in the non-IT wizard (hash in D1),
 * a session created by a Telegram-confirmed login (`s_…`, see login.ts), or DEMO_TOKEN when LOCAL_DEMO=1 on localhost.
 */
export async function authed(req: Request, c: Ctx): Promise<boolean> {
  const h = req.headers.get("authorization") ?? "";
  // Header only: a ?token= query param would leak into logs, history and Referer.
  if (!h.startsWith("Bearer ")) return false;
  const token = h.slice(7);
  if (!token) return false;
  if (isLocalDemo(req, c) && safeEq(token, DEMO_TOKEN)) return true;
  const envTok = (c.env.ADMIN_TOKEN ?? "").trim();
  if (envTok && safeEq(token, envTok)) return true;
  if (c.dbOk && (await sessionValid(c, token).catch(() => false))) return true;
  const stored = c.s.admin_hash;
  if (stored) {
    const [salt, hex] = stored.split(":");
    if (salt && hex) return safeEq(await sha256(salt + token), hex);
  }
  return false;
}

export async function makeAdminHash(password: string): Promise<string> {
  const salt = randomToken(16);
  return `${salt}:${await sha256(salt + password)}`;
}

export { hasAdmin };
