import { makeAdminHash } from "../auth";
import {
  botToken, Ctx, delS, hasAdmin, isLocalDemo, ownerId, setS, setupDone, setupMode, webhookSecret,
} from "../config";
import { tg, setWebhook } from "../telegram";
import { json, randomToken } from "../utils";

const STEPS = 5; // 1 admin password, 2 bot token, 3 webhook, 4 owner, 5 personalize/finish

function state(req: Request, c: Ctx) {
  const demo = isLocalDemo(req, c);
  return {
    mode: setupMode(c),
    done: setupDone(c) || demo,
    has_admin: hasAdmin(c) || demo,
    demo,
    step: Number(c.s.setup_step || 0),
    steps: STEPS,
    env: {
      bot_token: Boolean((c.env.BOT_TOKEN ?? "").trim()),
      owner: Boolean((c.env.OWNER_CHAT_ID ?? "").trim()),
      admin: Boolean((c.env.ADMIN_TOKEN ?? "").trim()),
      webhook_secret: Boolean((c.env.WEBHOOK_SECRET ?? "").trim()),
    },
    has: { bot_token: Boolean(botToken(c)), owner: Boolean(ownerId(c)), webhook: Boolean(webhookSecret(c)) },
    db_ok: c.dbOk,
  };
}

const setStep = async (c: Ctx, n: number) => {
  if (n > Number(c.s.setup_step || 0)) await setS(c, "setup_step", String(n));
};

/** Public setup endpoints (no secrets are ever returned). Returns null when the path isn't one of them. */
export async function setupPublic(req: Request, c: Ctx, url: URL): Promise<Response | null> {
  const p = url.pathname;
  if (p === "/api/setup/state" && req.method === "GET") return json(state(req, c));

  // Until an admin exists (and setup isn't finished) anyone may pick the mode and create the admin password.
  if (!c.dbOk) return json({ error: "Chưa tạo bảng D1. Chạy: pnpm db:remote" }, 503);
  if (p === "/api/setup/mode" && req.method === "PUT" && !hasAdmin(c)) {
    const b = (await req.json()) as { mode?: string };
    if (b.mode !== "it" && b.mode !== "nonit") return json({ error: "mode không hợp lệ" }, 400);
    await setS(c, "setup_mode", b.mode);
    return json({ ok: true });
  }
  if (p === "/api/setup/admin" && req.method === "POST") {
    if (hasAdmin(c)) return json({ error: "Đã có mật khẩu admin" }, 403);
    const b = (await req.json()) as { password?: string };
    const pw = (b.password ?? "").trim();
    if (pw.length < 10) return json({ error: "Mật khẩu tối thiểu 10 ký tự" }, 400);
    await setS(c, "admin_hash", await makeAdminHash(pw));
    if (!c.s.setup_mode) await setS(c, "setup_mode", "nonit");
    await setStep(c, 1);
    return json({ ok: true });
  }
  return null;
}

/** Authenticated setup endpoints. */
export async function setupApi(req: Request, c: Ctx, url: URL): Promise<Response | null> {
  const p = url.pathname;

  if (p === "/api/setup/mode" && req.method === "PUT") {
    const b = (await req.json()) as { mode?: string };
    if (b.mode !== "it" && b.mode !== "nonit") return json({ error: "mode không hợp lệ" }, 400);
    await setS(c, "setup_mode", b.mode);
    return json({ ok: true });
  }

  if (p === "/api/setup/token" && req.method === "POST") {
    if ((c.env.BOT_TOKEN ?? "").trim()) return json({ error: "BOT_TOKEN đang đặt trong env, không đổi trên web" }, 409);
    const b = (await req.json()) as { token?: string };
    const token = (b.token ?? "").trim();
    if (!/^\d{6,}:[\w-]{30,}$/.test(token)) return json({ error: "BOT_TOKEN sai định dạng (dạng 123456:ABC...)" }, 400);
    const r = await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json<any>();
    if (!r.ok) return json({ error: "Telegram từ chối token: " + (r.description ?? "") }, 400);
    await setS(c, "bot_token", token);
    await setStep(c, 2);
    return json({ ok: true, bot: { username: r.result.username, name: r.result.first_name } });
  }

  if (p === "/api/setup/webhook" && req.method === "POST") {
    if (!botToken(c)) return json({ error: "Chưa có BOT_TOKEN" }, 400);
    let secret = webhookSecret(c);
    if (!secret) { secret = randomToken(40); await setS(c, "webhook_secret", secret); }
    const r = await setWebhook(c, url.origin, secret);
    if (!r.ok) return json({ error: "setWebhook lỗi: " + (r.description ?? "") }, 502);
    await setStep(c, 3);
    return json({ ok: true, url: `${url.origin}/tg/…` });
  }

  if (p === "/api/setup/owner" && req.method === "DELETE") {
    // Re-open owner capture (only allowed while the id isn't pinned by env).
    if ((c.env.OWNER_CHAT_ID ?? "").trim()) return json({ error: "OWNER_CHAT_ID đang đặt trong env" }, 409);
    await delS(c, "owner_chat_id");
    await delS(c, "setup_done");
    return json({ ok: true });
  }

  if (p === "/api/setup/finish" && req.method === "POST") {
    await setS(c, "setup_done", "1");
    await setS(c, "setup_step", String(STEPS));
    return json({ ok: true });
  }

  if (p === "/api/setup/check" && req.method === "GET") return json(await runChecks(c, url));
  return null;
}

type Check = { id: string; label: string; ok: boolean | null; detail: string };

async function runChecks(c: Ctx, url: URL) {
  const checks: Check[] = [];
  const add = (id: string, label: string, ok: boolean | null, detail: string) => checks.push({ id, label, ok, detail });

  let schema = false;
  try {
    await c.env.DB.prepare("SELECT 1 FROM notes LIMIT 1").first();
    await c.env.DB.prepare("SELECT 1 FROM todos LIMIT 1").first();
    schema = true;
  } catch {}
  add("d1", "D1 + schema", schema, schema ? "Đã có bảng messages/notes/todos" : "Chưa chạy schema: pnpm db:remote");

  let r2 = false;
  try { await c.env.FILES.list({ limit: 1 }); r2 = true; } catch {}
  add("r2", "R2 bucket", r2, r2 ? "Truy cập được" : "Không truy cập được binding FILES");
  add("ai", "Workers AI", Boolean(c.env.AI), c.env.AI ? "Binding AI có sẵn" : "Thiếu [ai] binding");
  add("admin", "Mật khẩu / ADMIN_TOKEN", hasAdmin(c), hasAdmin(c) ? "Đã đặt" : "Chưa có ADMIN_TOKEN");

  if (botToken(c)) {
    const me = await tg(c, "getMe").catch(() => ({ ok: false } as any));
    add("bot", "BOT_TOKEN", me.ok, me.ok ? `@${me.result.username}` : me.description ?? "getMe lỗi");
    const wh = await tg(c, "getWebhookInfo").catch(() => ({ ok: false } as any));
    const secret = webhookSecret(c);
    const good = Boolean(wh.ok && secret && wh.result?.url === `${url.origin}/tg/${secret}`);
    add("webhook", "Webhook Telegram", good,
      good ? (wh.result.last_error_message ? `Có lỗi gần nhất: ${wh.result.last_error_message}` : "Đã trỏ đúng về Worker")
        : secret ? "Webhook chưa trỏ về domain này - chạy pnpm bot:connect" : "Chưa có WEBHOOK_SECRET");
  } else {
    add("bot", "BOT_TOKEN", false, "Chưa có BOT_TOKEN");
    add("webhook", "Webhook Telegram", false, "Cần BOT_TOKEN trước");
  }
  add("owner", "Owner chat id", Boolean(ownerId(c)), ownerId(c) ? "Đã đặt" : "Chưa có OWNER_CHAT_ID (gửi /start cho bot nếu dùng wizard)");

  // Cron is declared in wrangler.toml [triggers]; heartbeat written each scheduled() tick.
  const lastCron = Number(c.s.cron_last_ms || 0);
  const ageMs = lastCron ? Date.now() - lastCron : 0;
  if (lastCron && ageMs <= 5 * 60 * 1000) {
    add("cron", "Cron nhắc việc", true, `Đang chạy (heartbeat ${Math.max(1, Math.round(ageMs / 1000))}s trước)`);
  } else if (lastCron) {
    add(
      "cron",
      "Cron nhắc việc",
      false,
      `Ngừng chạy ${Math.round(ageMs / 60000)} phút rồi: nhắc việc không được gửi. Kiểm tra Cron Triggers của Worker trên Cloudflare`,
    );
  } else {
    add(
      "cron",
      "Cron nhắc việc",
      null,
      "Chưa thấy chạy lần nào. Sau khi deploy đợi khoảng 1 phút rồi kiểm tra lại (chạy local thì không có cron)",
    );
  }

  add("vectorize", "Vectorize (RAG)", Boolean(c.env.VECTORIZE), c.env.VECTORIZE ? "Binding VECTORIZE có sẵn" : "Thiếu [[vectorize]] binding");

  return { checks, all_ok: checks.every((x) => x.ok !== false) };
}
