import { synthesize } from "../ai/audio";
import { VOICE_REPLY_DISABLED } from "../ai/chat";
import { aiErrorText, MODEL_PRESETS } from "../ai/models";
import { tryManageMessage } from "../ai/actions";
import { aiReply, aiStream, managedText, testReply, Turn } from "../ai/chat";
import { addMemories, afterReply, clearSummary, deleteMemory, listMemories } from "../ai/memory";
import { aiProcessNote, NoteAiAction } from "../ai/parse";
import { FIXED_USER_NAME, REZE } from "../ai/personas/reze";
import { reindexAll } from "../ai/rag";
import { attach, detach, OwnerType } from "../attachments";
import { addClip, clipsAfter, deleteClip, recentClips } from "../clips";
import {
  botToken, Ctx, DEFAULTS, delS, getS, hasAdmin, ownerId, setS, setupDone, setupMode, SETTING_KEYS, tzOffset,
} from "../config";
import { MsgRow, saveMsg } from "../messages";
import { createNote, deleteNote, getNote, listNotes, NoteView, purgeNote, restoreNote, updateNote } from "../notes";
import { avatar, profiles } from "../profile";
import { sendTgAudio, STREAM_ABOVE, streamDocument, tg } from "../telegram";
import { createTodo, deleteTodo, getTodo, listTodos, purgeTodo, restoreTodo, TodoFilter, updateTodo } from "../todos";
import { guessMime, json, now, safeDecode, safeName, toBase64 } from "../utils";
import { lifeApi } from "./life";
import { syncApi } from "./sync";

export async function api(req: Request, c: Ctx, url: URL): Promise<Response> {
  const p = url.pathname;
  const owner = ownerId(c) || "owner";
  const db = c.env.DB;
  const method = req.method;

  if (p === "/api/status" && method === "GET") {
    const [me, wh] = await Promise.all([
      tg(c, "getMe").catch((e) => ({ ok: false, description: String(e) } as any)),
      tg(c, "getWebhookInfo").catch(() => ({ ok: false, result: {} } as any)),
    ]);
    const counts = await db.prepare(
      "SELECT (SELECT COUNT(*) FROM messages) m, (SELECT COUNT(*) FROM files) f, (SELECT COUNT(*) FROM notes WHERE deleted_ms IS NULL AND archived=0) n, (SELECT COUNT(*) FROM todos WHERE deleted_ms IS NULL AND archived=0 AND done=0) t",
    ).first();
    return json({
      ok: true,
      mode: setupMode(c),
      setup_done: setupDone(c),
      bot: me.ok ? { username: me.result.username, name: me.result.first_name } : null,
      bot_error: me.ok ? null : me.description ?? "getMe failed",
      owner_set: /^\d{5,}$/.test(ownerId(c)),
      owner_id: ownerId(c),
      webhook: wh.result ?? {},
      counts: counts ?? { m: 0, f: 0, n: 0, t: 0 },
    });
  }

  if (p === "/api/sync") return syncApi(req, c, url);
  if (p.startsWith("/api/life/")) return lifeApi(req, c, url);

  // ---------- Telegram profile (names + avatars of the owner and the bot) ----------
  if (p === "/api/profile" && method === "GET") return json(await profiles(c));
  const av = p.match(/^\/api\/profile\/avatar\/(user|bot)$/);
  if (av && method === "GET") return (await avatar(c, av[1] as "user" | "bot")) ?? json({ error: "Không có ảnh đại diện" }, 404);
  if (p === "/api/profile/sync" && method === "POST") {
    // Copy the Telegram display names into the AI settings (what the AI calls you / itself).
    const { user, bot } = await profiles(c);
    if (!user && !bot) return json({ error: "Không đọc được thông tin từ Telegram" }, 502);
    if (user?.name) await setS(c, "user_name", user.name);
    if (bot?.name) await setS(c, "bot_name", bot.name);
    return json({ ok: true, user_name: user?.name ?? null, bot_name: bot?.name ?? null });
  }

  // ---------- clipboard history ----------
  if (p === "/api/clips" && method === "GET") {
    const after = url.searchParams.get("after");
    if (after !== null) return json({ clips: await clipsAfter(c, Math.max(0, Number(after) || 0)) });
    return json({ clips: await recentClips(c, Math.min(200, Number(url.searchParams.get("limit")) || 50)) });
  }
  if (p === "/api/clips" && method === "POST") {
    const b = (await req.json()) as { text?: string; src?: string };
    const clip = await addClip(c, b.text ?? "", b.src ?? "web");
    return clip ? json({ ok: true, clip }) : json({ error: "Nội dung trống" }, 400);
  }
  const cm = p.match(/^\/api\/clips\/(\d+)$/);
  if (cm && method === "DELETE") {
    await deleteClip(c, Number(cm[1]));
    return json({ ok: true });
  }

  // ---------- messages / chat ----------
  if (p === "/api/messages" && method === "GET") {
    if (url.searchParams.get("after") === "latest") {
      const r = await db.prepare("SELECT COALESCE(MAX(id),0) id FROM messages").first<{ id: number }>();
      return json({ messages: [], last_id: r?.id ?? 0 });
    }
    const cols = `SELECT m.id,m.dir,m.src,m.text,m.ts,m.file_id,f.name file_name,f.size file_size,f.mime file_mime
       FROM messages m LEFT JOIN files f ON f.id=m.file_id`;
    // ?before=<id> (or before=latest): the newest page of what came earlier, for opening the chat and scrolling back.
    const before = url.searchParams.get("before");
    if (before !== null) {
      const limit = 60;
      const { results } = await db.prepare(`${cols} WHERE m.id<? ORDER BY m.id DESC LIMIT ?`)
        .bind(before === "latest" ? Number.MAX_SAFE_INTEGER : Number(before) || 0, limit + 1).all();
      return json({ messages: results.slice(0, limit).reverse(), more: results.length > limit });
    }
    const after = Number(url.searchParams.get("after") ?? 0);
    const { results } = await db.prepare(`${cols} WHERE m.id>? ORDER BY m.id ASC LIMIT 200`).bind(after).all();
    return json({ messages: results });
  }

  if (p === "/api/messages" && method === "POST") {
    const b = (await req.json()) as { text?: string; file_id?: number | null; stream?: boolean };
    const text = (b.text ?? "").trim();
    const fileId = b.file_id ? Number(b.file_id) : null;
    if (!text && !fileId) return json({ error: "Nội dung tin nhắn trống" }, 400);

    const userMsg = await saveMsg(c, owner, "in", "web", text, fileId);
    const aiEnabled = Boolean(text) && getS(c, "ai_enabled") === "1";
    // Same pipeline as Telegram: "chi 45k phở" is booked here too, not just talked about.
    const manage = async () => {
      const managed = text && !text.startsWith("/") ? await tryManageMessage(c, text) : null;
      if (!managed) return null;
      const message = await saveMsg(c, owner, "out", "ai", await managedText(c, managed));
      c.bg?.(afterReply(c));
      return { message, confirm: Boolean(managed.needConfirm) };
    };

    if (b.stream) {
      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const enc = new TextEncoder();
      // The work goes on when the browser is closed: what was asked for is still written and answered.
      const sendEv = (ev: string, data: unknown) => writer.write(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => {});
      const work = (async () => {
        try {
          await sendEv("user", { message: userMsg });
          const managed = await manage().catch((e) => (console.error("web manage", e), { message: null, confirm: false }));
          if (managed) {
            await sendEv("ai", managed.message ? managed
              : { message: await saveMsg(c, owner, "out", "system", "Em xử lý bị lỗi rồi. Anh xem lại sổ trước khi gửi lại nha.") });
          } else if (aiEnabled) {
            let partial = "";
            try {
              const full = await aiStream(c, async (t) => { partial += t; await sendEv("delta", { t }); });
              if (full) {
                await sendEv("ai", { message: await saveMsg(c, owner, "out", "ai", full) });
                c.bg?.(afterReply(c));
              }
            } catch (e) {
              console.error("web ai stream", e);
              const keep = partial.trim();
              const m = keep
                ? await saveMsg(c, owner, "out", "ai", keep)
                : await saveMsg(c, owner, "out", "system", aiErrorText(e));
              await sendEv("ai", { message: m });
            }
          }
          await sendEv("done", { ok: true });
        } catch (err) {
          console.error("sse writer", err);
        } finally {
          await writer.close().catch(() => {});
        }
      })();
      c.bg?.(work);
      return new Response(readable, {
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" },
      });
    }

    const created: MsgRow[] = [userMsg];
    const managed = await manage();
    if (managed) return json({ ok: true, messages: [...created, managed.message], confirm: managed.confirm });
    if (aiEnabled) {
      try {
        const reply = await aiReply(c);
        if (reply) {
          created.push(await saveMsg(c, owner, "out", "ai", reply));
          c.bg?.(afterReply(c));
        }
      } catch (e) {
        console.error("web ai reply", e);
        created.push(await saveMsg(c, owner, "out", "system", aiErrorText(e)));
      }
    }
    return json({ ok: true, messages: created });
  }

  if (p === "/api/messages" && method === "DELETE") {
    await db.prepare("DELETE FROM messages").run();
    await clearSummary(c);
    return json({ ok: true });
  }

  // ---------- long-term memory ----------
  if (p === "/api/memories" && method === "GET") {
    return json({ memories: await listMemories(c), summary: getS(c, "chat_summary") });
  }
  if (p === "/api/memories" && method === "POST") {
    const b = (await req.json()) as { text?: string };
    const [m] = await addMemories(c, [b.text ?? ""], "manual");
    return m ? json({ ok: true, memory: m }) : json({ error: "Nội dung quá ngắn" }, 400);
  }
  if (p === "/api/memories/summary" && method === "DELETE") {
    await clearSummary(c);
    return json({ ok: true });
  }
  const mm = p.match(/^\/api\/memories\/(\d+)$/);
  if (mm && method === "DELETE") {
    await deleteMemory(c, Number(mm[1]));
    return json({ ok: true });
  }

  // ---------- files ----------
  if (p === "/api/files" && method === "POST") {
    // Raw body upload; filename in X-Filename (URL-encoded). ?tg=0 stores only (note/todo attachments).
    const name = safeDecode(req.headers.get("x-filename") ?? "file") || "file";
    const caption = safeDecode(req.headers.get("x-caption") ?? "").trim();
    const src = req.headers.get("x-source") === "web" ? "web" : "app";
    const silent = url.searchParams.get("silent") === "1";
    const toTg = url.searchParams.get("tg") !== "0";
    // The desktop app always sends octet-stream: infer from the extension so images preview on the web.
    const ct = (req.headers.get("content-type") ?? "").split(";")[0].trim();
    const mime = ct && ct !== "application/octet-stream" ? ct : guessMime(name);
    const tooBig = () => json({ error: "Tệp quá lớn (tối đa 50MB)" }, 413);
    const announced = Number(req.headers.get("content-length") ?? 0);
    if (announced > 50 * 1024 * 1024) return tooBig();

    const key = `out/${Date.now()}-${safeName(name)}`;
    let buf: ArrayBuffer | null = null;
    let size: number;
    if (announced > STREAM_ABOVE && req.body) {
      size = (await c.env.FILES.put(key, req.body, { httpMetadata: { contentType: mime } })).size;
    } else {
      buf = await req.arrayBuffer();
      size = buf.byteLength;
      if (!size) return json({ error: "Tệp rỗng" }, 400);
      if (size > 50 * 1024 * 1024) return tooBig();
      await c.env.FILES.put(key, buf, { httpMetadata: { contentType: mime } });
    }

    let tgOk = false;
    let tgErr: string | null = null;
    if (toTg) {
      try {
        const send = () => {
          const fd = new FormData();
          fd.append("chat_id", owner);
          if (caption) fd.append("caption", caption.slice(0, 1024));
          fd.append("document", new Blob([buf!], { type: mime }), name);
          return tg(c, "sendDocument", fd);
        };
        const r = await (buf ? send() : streamDocument(c, owner, key, name, mime, caption));
        tgOk = r.ok;
        if (!r.ok) tgErr = r.description ?? "telegram error";
      } catch (e) {
        tgErr = String((e as Error)?.message ?? e);
      }
      if (!tgOk && src === "app") {
        await c.env.FILES.delete(key).catch(() => {});
        return json({ error: tgErr ?? "telegram error" }, 502);
      }
    }

    const ts = now();
    const row = await db.prepare("INSERT INTO files(r2_key,name,mime,size,dir,chat_id,ts) VALUES(?,?,?,?,'out',?,?)")
      .bind(key, name, mime, size, owner, ts).run();
    const fileId = row.meta.last_row_id as number;
    const msgRow = toTg && !silent ? await saveMsg(c, owner, "in", src, caption, fileId) : null;
    return json({
      ok: true, id: fileId, tg_ok: tgOk, tg_error: tgErr,
      file: { id: fileId, name, mime, size, dir: "out", ts }, message: msgRow,
    });
  }

  if (p === "/api/files" && method === "GET") {
    const { results } = await db.prepare("SELECT id,name,mime,size,dir,ts FROM files ORDER BY id DESC LIMIT 200").all();
    return json({ files: results });
  }

  const fm = p.match(/^\/api\/files\/(\d+)$/);
  if (fm && method === "GET") {
    const row = await db.prepare("SELECT r2_key,name,mime FROM files WHERE id=?")
      .bind(Number(fm[1])).first<{ r2_key: string; name: string; mime: string }>();
    if (!row) return json({ error: "not found" }, 404);
    // Stored files never change: ETag + long private cache, and Range so audio/video can seek
    // without downloading the whole file.
    const obj = await c.env.FILES.get(row.r2_key, { onlyIf: req.headers, range: req.headers });
    if (!obj) return json({ error: "gone" }, 404);
    const headers = new Headers({
      "content-type": row.mime || "application/octet-stream",
      "content-disposition": `${url.searchParams.get("inline") === "1" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "cache-control": "private, max-age=604800, immutable",
      "accept-ranges": "bytes",
      etag: obj.httpEtag,
    });
    if (!("body" in obj)) return new Response(null, { status: 304, headers }); // If-None-Match matched
    const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
    if (req.headers.has("range") && r) {
      const len = Math.min(obj.size, r.suffix ?? r.length ?? obj.size - (r.offset ?? 0));
      const start = r.suffix !== undefined ? obj.size - len : r.offset ?? 0;
      headers.set("content-range", `bytes ${start}-${start + len - 1}/${obj.size}`);
      headers.set("content-length", String(len));
      return new Response(obj.body, { status: 206, headers });
    }
    headers.set("content-length", String(obj.size));
    return new Response(obj.body, { headers });
  }

  if (fm && method === "DELETE") {
    const fileId = Number(fm[1]);
    const row = await db.prepare("SELECT r2_key FROM files WHERE id=?").bind(fileId).first<{ r2_key: string }>();
    if (!row) return json({ error: "not found" }, 404);
    await c.env.FILES.delete(row.r2_key).catch(() => {});
    await db.prepare("DELETE FROM files WHERE id=?").bind(fileId).run();
    await db.prepare("DELETE FROM attachments WHERE file_id=?").bind(fileId).run();
    await db.prepare("DELETE FROM messages WHERE file_id=? AND text=''").bind(fileId).run();
    await db.prepare("UPDATE messages SET file_id=NULL WHERE file_id=?").bind(fileId).run();
    return json({ ok: true });
  }

  // ---------- notes ----------
  if (p === "/api/notes/ai" && method === "POST") {
    const b = (await req.json()) as { title?: string; body?: string; kind?: string; action?: string };
    const action: NoteAiAction = b.action === "checklist" || b.action === "summarize" ? b.action : "organize";
    try {
      const res = await aiProcessNote(c, { title: b.title ?? "", body: b.body ?? "", kind: b.kind, action });
      return json({ ok: true, ...res });
    } catch (e) {
      return json({ error: aiErrorText(e) }, 502);
    }
  }
  if (p === "/api/notes" && method === "GET") {
    const rawView = url.searchParams.get("view") ?? "active";
    const view: NoteView = rawView === "archive" || rawView === "trash" ? rawView : "active";
    const color = url.searchParams.get("color") ?? "";
    return json({ notes: await listNotes(c, url.searchParams.get("q") ?? "", 150, view, color), tz: tzOffset(c) });
  }
  if (p === "/api/notes" && method === "POST") {
    const b = (await req.json()) as { title?: string; body?: string; kind?: string; color?: string; pinned?: boolean; file_ids?: number[] };
    const fids = b.file_ids ?? [];
    if (!(b.title ?? "").trim() && !(b.body ?? "").trim() && !fids.length) return json({ error: "Ghi chú trống" }, 400);
    const n = await createNote(c, b.title ?? "", b.body ?? "", fids, { kind: b.kind, color: b.color, pinned: b.pinned });
    return json({ ok: true, note: await getNote(c, n.id) });
  }
  const nmRestore = p.match(/^\/api\/notes\/(\d+)\/restore$/);
  if (nmRestore && method === "POST") {
    const ok = await restoreNote(c, Number(nmRestore[1]));
    return ok ? json({ ok: true }) : json({ error: "not found" }, 404);
  }
  const nm = p.match(/^\/api\/notes\/(\d+)$/);
  if (nm) {
    const id = Number(nm[1]);
    if (method === "GET") {
      const n = await getNote(c, id);
      return n ? json({ note: n }) : json({ error: "not found" }, 404);
    }
    if (method === "PUT") {
      const b = (await req.json()) as { title?: string; body?: string; kind?: string; color?: string; pinned?: boolean; archived?: boolean };
      return (await updateNote(c, id, b)) ? json({ ok: true, note: await getNote(c, id) }) : json({ error: "not found" }, 404);
    }
    if (method === "DELETE") {
      if (url.searchParams.get("purge") === "1") await purgeNote(c, id);
      else await deleteNote(c, id);
      return json({ ok: true });
    }
  }

  // ---------- todos ----------
  if (p === "/api/todos" && method === "GET") {
    const rawF = (url.searchParams.get("filter") ?? "open") as TodoFilter;
    const f: TodoFilter = ["open", "done", "all", "today", "archive", "trash"].includes(rawF) ? rawF : "open";
    const tz = tzOffset(c);
    const shift = tz * 3600;
    const localDay = Math.floor((now() + shift) / 86400);
    const endOfToday = (localDay + 1) * 86400 - shift - 1;
    const q = url.searchParams.get("q") ?? "";
    const color = url.searchParams.get("color") ?? "";
    return json({ todos: await listTodos(c, f, 200, endOfToday, q, color), tz });
  }
  if (p === "/api/todos" && method === "POST") {
    const b = (await req.json()) as {
      title?: string; body?: string; color?: string; pinned?: boolean;
      due_ts?: number | null; remind_ts?: number | null; repeat?: string; all_day?: boolean;
      priority?: number; file_ids?: number[];
    };
    if (!(b.title ?? "").trim()) return json({ error: "Thiếu tiêu đề" }, 400);
    const t = await createTodo(c, {
      title: b.title!, body: b.body, color: b.color, pinned: b.pinned,
      due_ts: b.due_ts, remind_ts: b.remind_ts, repeat: b.repeat, all_day: b.all_day,
      priority: b.priority,
    }, b.file_ids ?? []);
    return json({ ok: true, todo: await getTodo(c, t.id) });
  }
  const tmRestore = p.match(/^\/api\/todos\/(\d+)\/restore$/);
  if (tmRestore && method === "POST") {
    const ok = await restoreTodo(c, Number(tmRestore[1]));
    return ok ? json({ ok: true }) : json({ error: "not found" }, 404);
  }
  const tm = p.match(/^\/api\/todos\/(\d+)$/);
  if (tm) {
    const id = Number(tm[1]);
    if (method === "GET") {
      const t = await getTodo(c, id);
      return t ? json({ todo: t }) : json({ error: "not found" }, 404);
    }
    if (method === "PUT") {
      const b = (await req.json()) as Parameters<typeof updateTodo>[2];
      return (await updateTodo(c, id, b)) ? json({ ok: true, todo: await getTodo(c, id) }) : json({ error: "not found" }, 404);
    }
    if (method === "DELETE") {
      if (url.searchParams.get("purge") === "1") await purgeTodo(c, id);
      else await deleteTodo(c, id);
      return json({ ok: true });
    }
  }

  // attachments for notes/todos: POST {file_id} / DELETE ?file_id=
  const am = p.match(/^\/api\/(notes|todos)\/(\d+)\/files$/);
  if (am) {
    const type: OwnerType = am[1] === "notes" ? "note" : "todo";
    const id = Number(am[2]);
    if (method === "POST") {
      const b = (await req.json()) as { file_id?: number };
      if (!b.file_id) return json({ error: "Thiếu file_id" }, 400);
      await attach(c, type, id, Number(b.file_id));
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await detach(c, type, id, Number(url.searchParams.get("file_id")));
      return json({ ok: true });
    }
  }

  // ---------- settings (no secrets) ----------
  if (p === "/api/settings" && method === "GET") {
    const settings: Record<string, string | boolean> = {};
    for (const k of SETTING_KEYS) settings[k] = getS(c, k);
    settings.ai_enabled = getS(c, "ai_enabled") === "1";
    return json({
      settings,
      defaults: DEFAULTS,
      persona_rag: {
        id: REZE.id,
        name: REZE.name,
        version: REZE.version,
        user_name: FIXED_USER_NAME,
        pronouns: REZE.pronouns,
        lore_count: REZE.lore.length,
        source: "src/ai/personas/reze.ts",
      },
      secrets: { bot_token: Boolean(botToken(c)), owner: Boolean(ownerId(c)), admin: hasAdmin(c) },
      ai_enabled: settings.ai_enabled, // legacy fields used by the old desktop client
    });
  }
  if (p === "/api/settings" && method === "PUT") {
    const b = (await req.json()) as Record<string, string | boolean | undefined>;
    for (const k of SETTING_KEYS) {
      if (!(k in b) || b[k] === undefined) continue;
      let v = typeof b[k] === "boolean" ? (b[k] ? "1" : "0") : String(b[k]);
      if (k === "timezone" && !(Number(v) >= -12 && Number(v) <= 14)) return json({ error: "timezone phải từ -12 đến 14" }, 400);
      if ((k.startsWith("model_") || k === "system_prompt") && !v.trim()) { await delS(c, k); continue; } // empty = default
      if (v === DEFAULTS[k]) { await delS(c, k); continue; } // keep following the code's defaults
      await setS(c, k, v.trim() === v ? v : k === "system_prompt" ? v : v.trim());
    }
    return json({ ok: true });
  }
  // Try the personalization (saved, or still being edited) without touching the chat history.
  if (p === "/api/ai/test" && method === "POST") {
    const b = (await req.json()) as { settings?: Record<string, string | boolean>; turns?: { role: string; content: string }[] };
    const draft: Record<string, string> = { ...c.s };
    for (const [k, v] of Object.entries(b.settings ?? {})) {
      if (!SETTING_KEYS.includes(k) || v === undefined || v === null) continue;
      const val = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
      if ((k.startsWith("model_") || k === "system_prompt") && !val.trim()) delete draft[k];
      else draft[k] = val;
    }
    const turns = (b.turns ?? [])
      .filter((t) => (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
      .slice(-12)
      .map((t): Turn => ({ role: t.role as Turn["role"], content: t.content.slice(0, 2000) }));
    if (turns[turns.length - 1]?.role !== "user") return json({ error: "Nhập một tin nhắn để thử" }, 400);
    try {
      return json({ ok: true, reply: await testReply({ ...c, s: draft }, turns) });
    } catch (e) {
      return json({ error: aiErrorText(e) }, 502);
    }
  }
  if (p === "/api/rag/reindex" && method === "POST") {
    return json({ ok: true, notes: await reindexAll(c) });
  }

  // Preview / train Reze TTS; optionally push to Telegram.
  if (p === "/api/tts" && method === "POST") {
    if (VOICE_REPLY_DISABLED) {
      return json({ error: "Flow giọng đang tạm tắt. Bot chỉ trả lời bằng chữ." }, 503);
    }
    const b = (await req.json()) as { text?: string; voice?: string; send_tg?: boolean };
    const text = (b.text ?? "").trim();
    if (!text) return json({ error: "Nhập văn bản để đọc (Aura-2 tốt nhất với tiếng Anh)" }, 400);
    try {
      const tts = await synthesize(c, text, { voice: b.voice });
      if (b.send_tg) {
        const chat = ownerId(c);
        if (!chat) return json({ error: "Chưa liên kết owner Telegram" }, 400);
        const name = getS(c, "bot_name") || "Reze";
        await sendTgAudio(c, chat, tts.bytes, {
          mime: tts.mime,
          title: name,
          performer: name,
          caption: text.slice(0, 1024),
          historyText: text,
          src: "system",
        });
      }
      return json({
        ok: true,
        voice: tts.voice,
        lang: tts.lang,
        mime: tts.mime,
        bytes: tts.bytes.byteLength,
        audio_base64: toBase64(tts.bytes),
        sent_tg: Boolean(b.send_tg),
      });
    } catch (e) {
      return json({ error: aiErrorText(e) }, 502);
    }
  }

  if (p === "/api/models" && method === "GET") {
    return json({ ok: true, presets: MODEL_PRESETS, defaults: DEFAULTS });
  }

  return json({ error: "not found" }, 404);
}
