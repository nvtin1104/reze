import { api } from "./api";
import { setupApi, setupPublic } from "./api/setup";
import { authed, blockedResponse, passwordLogin } from "./auth";
import { handleUpdate, runJob } from "./bot";
import { Env, getS, loadCtx, setS, webhookSecret } from "./config";
import { retryInbox } from "./inbox";
import { runRecurring } from "./life/recurring";
import { authApi } from "./login";
import { runReminders } from "./reminders";
import { json, safeEq } from "./utils";

export type { Env };

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    // Static web UI (Vite build in ./dist). Anything that isn't API/webhook is an asset or the SPA shell.
    if (!path.startsWith("/api/") && !path.startsWith("/tg/")) return env.ASSETS.fetch(req);

    const c = await loadCtx(env);
    c.bg = (p) => ctx.waitUntil(p.catch((e) => console.error("bg", e)));

    const secret = webhookSecret(c);
    if (secret && path === `/tg/${secret}` && req.method === "POST") {
      if (!safeEq(req.headers.get("x-telegram-bot-api-secret-token") ?? "", secret)) {
        return new Response("forbidden", { status: 403 });
      }
      const upd = (await req.json()) as any;
      // Stored before Telegram gets its "ok"; if that fails, Telegram sends the update again.
      let work: (() => Promise<void>) | null;
      try {
        work = await handleUpdate(c, upd);
      } catch (e) {
        console.error("accept", e);
        return new Response("retry", { status: 500 });
      }
      if (work) ctx.waitUntil(work().catch((e) => console.error("update", e)));
      return new Response("ok");
    }

    if (path.startsWith("/api/")) {
      try {
        const pub = path.startsWith("/api/setup/") ? await setupPublic(req, c, url) : null;
        if (pub) return pub;
        if (path.startsWith("/api/auth/")) {
          if (!c.dbOk) return json({ error: "Chưa tạo bảng D1. Chạy: pnpm db:remote" }, 503);
          if (path === "/api/auth/password" && req.method === "POST") return await passwordLogin(req, c);
          return await authApi(req, c, url);
        }
        const who = await authed(req, c);
        if (who === "blocked") return blockedResponse();
        if (who !== "ok") return json({ error: "unauthorized" }, 401);
        if (!c.dbOk) return json({ error: "Chưa tạo bảng D1. Chạy: pnpm db:remote" }, 503);
        const setup = path.startsWith("/api/setup/") ? await setupApi(req, c, url) : null;
        return setup ?? (await api(req, c, url));
      } catch (e) {
        return json({ error: String((e as Error).message ?? e) }, 500);
      }
    }
    return new Response("not found", { status: 404 });
  },

  // Cron trigger (every minute): heartbeat, messages that were cut off, monthly expenses, due todo reminders.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      loadCtx(env)
        .then(async (c) => {
          if (c.dbOk) await setS(c, "cron_last_ms", String(Date.now())).catch((e) => console.error("cron heartbeat", e));
          if (c.dbOk) await retryInbox(c, runJob).catch((e) => console.error("inbox", e));
          if (c.dbOk && getS(c, "life_enabled") === "1") await runRecurring(c).catch((e) => console.error("recurring", e));
          await runReminders(c);
        })
        .catch((e) => console.error("cron", e)),
    );
  },
} satisfies ExportedHandler<Env>;
