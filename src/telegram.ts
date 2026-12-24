import { botToken, Ctx } from "./config";
import { MsgRow, saveMsg } from "./messages";
import { guessMime, now, randomToken, safeName } from "./utils";

export const MAX_FILE = 20 * 1024 * 1024; // Telegram getFile limit
export const ALLOWED_UPDATES = ["message", "callback_query"];

export type TgResult = { ok: boolean; result?: any; description?: string };

export async function tg(c: Ctx, method: string, body?: BodyInit, json_?: unknown, headers?: Record<string, string>): Promise<TgResult> {
  const token = botToken(c);
  if (!token) return { ok: false, description: "Chưa có BOT_TOKEN" };
  const init: RequestInit = { method: "POST" };
  if (headers) init.headers = headers;
  if (body) init.body = body;
  else if (json_) {
    init.body = JSON.stringify(json_);
    init.headers = { "content-type": "application/json" };
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, init);
  return (await res.json()) as TgResult;
}

/** Files above this are streamed: a Worker has 128MB, and a form needs a second copy of the file. */
export const STREAM_ABOVE = 10 * 1024 * 1024;

/** sendDocument for a file already in R2, without loading it into memory. */
export async function streamDocument(c: Ctx, chat: string, key: string, name: string, mime: string, caption = ""): Promise<TgResult> {
  const obj = await c.env.FILES.get(key);
  if (!obj) return { ok: false, description: "Không tìm thấy tệp" };
  const mark = `reze${randomToken(24)}`;
  const field = (n: string, v: string) => `--${mark}\r\ncontent-disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`;
  const enc = new TextEncoder();
  const head = enc.encode(field("chat_id", chat) + (caption ? field("caption", caption.slice(0, 1024)) : "")
    + `--${mark}\r\ncontent-disposition: form-data; name="document"; filename="${name.replace(/["\r\n]/g, "_")}"\r\ncontent-type: ${mime.replace(/[\r\n]/g, "")}\r\n\r\n`);
  const tail = enc.encode(`\r\n--${mark}--\r\n`);
  const { readable, writable } = new FixedLengthStream(head.length + obj.size + tail.length);
  const part = async (b: Uint8Array) => { const w = writable.getWriter(); await w.write(b); w.releaseLock(); };
  const pump = (async () => {
    await part(head);
    await obj.body.pipeTo(writable, { preventClose: true });
    await part(tail);
    await writable.close();
  })();
  pump.catch((e) => console.error("stream document", e));
  return tg(c, "sendDocument", readable, undefined, { "content-type": `multipart/form-data; boundary=${mark}` });
}

export type InlineKeyboard = { text: string; callback_data: string }[][];

/** Replace the text of a bot message (a confirm card). Without a keyboard the buttons go away. */
export async function editCard(
  c: Ctx,
  msg: { chat_id: number | string; message_id: number } | undefined,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<void> {
  if (!msg) return;
  await tg(c, "editMessageText", undefined, {
    chat_id: msg.chat_id,
    message_id: msg.message_id,
    text: text.slice(0, 4000),
    reply_markup: { inline_keyboard: keyboard ?? [] },
  }).catch((e) => console.error("editCard", e));
}

/** Send a message to the owner's Telegram and record it in the conversation history. */
export async function sendTgText(
  c: Ctx,
  chat: string,
  text: string,
  src: "ai" | "system",
  keyboard?: InlineKeyboard,
): Promise<MsgRow & { tg_message_id?: number }> {
  const payload: Record<string, unknown> = { chat_id: chat, text: text.slice(0, 4000) };
  if (keyboard?.length) payload.reply_markup = { inline_keyboard: keyboard };
  const r = await tg(c, "sendMessage", undefined, payload);
  if (!r.ok) throw new Error(r.description ?? "sendMessage failed");
  const row = await saveMsg(c, chat, "out", src, text);
  const sent = (r as { result?: { message_id?: number } }).result?.message_id;
  return typeof sent === "number" ? { ...row, tg_message_id: sent } : row;
}

/**
 * Send MP3/OGG audio via Telegram `sendAudio` (Aura-2 / Workers AI MP3).
 * Records the caption/text in history so web chat still shows the reply.
 */
export async function sendTgAudio(
  c: Ctx,
  chat: string,
  bytes: ArrayBuffer,
  opts: {
    filename?: string;
    mime?: string;
    title?: string;
    performer?: string;
    caption?: string;
    src?: "ai" | "system";
    historyText?: string;
  } = {},
): Promise<MsgRow> {
  const mime = opts.mime || "audio/mpeg";
  const filename = opts.filename || (mime.includes("ogg") ? "reze.ogg" : "reze.mp3");
  const fd = new FormData();
  fd.append("chat_id", chat);
  fd.append("audio", new Blob([bytes], { type: mime }), filename);
  if (opts.title) fd.append("title", opts.title.slice(0, 64));
  if (opts.performer) fd.append("performer", opts.performer.slice(0, 64));
  if (opts.caption) fd.append("caption", opts.caption.slice(0, 1024));
  const r = await tg(c, "sendAudio", fd);
  if (!r.ok) throw new Error(r.description ?? "sendAudio failed");
  return saveMsg(c, chat, "out", opts.src ?? "ai", opts.historyText ?? opts.caption ?? "[voice]");
}

/** Prefer voice-note bubble when bytes look like OGG; otherwise sendAudio (MP3). */
export async function sendTgVoiceNote(
  c: Ctx,
  chat: string,
  bytes: ArrayBuffer,
  opts: {
    mime?: string;
    caption?: string;
    src?: "ai" | "system";
    historyText?: string;
    title?: string;
  } = {},
): Promise<MsgRow> {
  const mime = opts.mime || "audio/mpeg";
  const asVoice = /ogg|opus/i.test(mime);
  if (asVoice) {
    const fd = new FormData();
    fd.append("chat_id", chat);
    fd.append("voice", new Blob([bytes], { type: mime }), "voice.ogg");
    if (opts.caption) fd.append("caption", opts.caption.slice(0, 1024));
    const r = await tg(c, "sendVoice", fd);
    if (!r.ok) throw new Error(r.description ?? "sendVoice failed");
    return saveMsg(c, chat, "out", opts.src ?? "ai", opts.historyText ?? opts.caption ?? "[voice]");
  }
  return sendTgAudio(c, chat, bytes, {
    mime,
    title: opts.title ?? "Reze",
    performer: "Reze",
    caption: opts.caption,
    src: opts.src,
    historyText: opts.historyText,
  });
}

export type TgFile = { file_id: string; file_unique_id?: string; file_name?: string; mime_type?: string; file_size?: number };
type TgPhoto = { file_id: string; file_unique_id?: string; file_size?: number; width?: number; height?: number };
export type TgMsg = {
  message_id?: number;
  chat: { id: number; type: string };
  from?: { id: number };
  text?: string;
  caption?: string;
  document?: TgFile;
  photo?: TgPhoto[];
  audio?: TgFile;
  video?: TgFile;
  voice?: TgFile;
  reply_to_message?: TgMsg;
};

export type Picked = TgFile & {
  kind: "photo" | "voice" | "audio" | "other";
  /** Smaller rendition of a photo, enough for the vision model (Telegram already resized it). */
  preview_id?: string;
};

export function pickFile(m: TgMsg): Picked | undefined {
  if (m.document) return { ...m.document, kind: "other" };
  if (m.photo?.length) {
    const p = m.photo[m.photo.length - 1];
    const small = [...m.photo].reverse().find((s) => Math.max(s.width ?? 0, s.height ?? 0) <= 1024);
    return { ...p, file_name: "photo.jpg", mime_type: "image/jpeg", kind: "photo", preview_id: small && small.file_id !== p.file_id ? small.file_id : undefined };
  }
  if (m.voice) return { ...m.voice, file_name: "voice.ogg", mime_type: "audio/ogg", kind: "voice" };
  if (m.audio) return { ...m.audio, kind: "audio" };
  if (m.video) return { ...m.video, kind: "other" };
  return undefined;
}

export type Ingested = {
  id: number; key: string; name: string; mime: string; kind: string;
  /** File bytes when they were small enough to keep in memory (saves an R2 read for voice/vision). */
  bytes?: ArrayBuffer;
  preview_id?: string;
};

const KEEP_IN_MEMORY = 10 * 1024 * 1024;

/** Download a Telegram file by file_id. */
export async function downloadTg(c: Ctx, fileId: string): Promise<{ res: Response; path: string; size?: number } | string> {
  const info = await tg(c, "getFile", undefined, { file_id: fileId });
  if (!info.ok || !info.result?.file_path) {
    console.error("getFile", info.description);
    return "Không lấy được tệp từ Telegram, hãy gửi lại.";
  }
  const res = await fetch(`https://api.telegram.org/file/bot${botToken(c)}/${info.result.file_path}`);
  if (!res.ok || !res.body) {
    console.error("tg file download", res.status);
    return "Không tải được tệp từ Telegram, hãy gửi lại.";
  }
  return { res, path: info.result.file_path as string, size: info.result.file_size as number | undefined };
}

/**
 * Download a Telegram file into R2 and register it in `files`.
 * The same Telegram file (file_unique_id) is stored once: sending it again, or replying to it with
 * /note or /todo, reuses the stored copy without downloading anything.
 * Returns null when there is no file, or false when it could not be stored (the owner has been told why).
 */
export async function ingestFile(c: Ctx, f: Picked | undefined, owner: string): Promise<Ingested | null | false> {
  if (!f) return null;
  const fail = async (why: string) => {
    await sendTgText(c, owner, why, "system").catch((e) => console.error("ingest notice", e));
    return false as const;
  };
  const prefix = f.file_unique_id ? `in/tg-${safeName(f.file_unique_id)}-` : "";
  if (prefix) {
    const old = await c.env.DB.prepare("SELECT id,r2_key,name,mime FROM files WHERE substr(r2_key,1,?)=? ORDER BY id DESC LIMIT 1")
      .bind(prefix.length, prefix).first<{ id: number; r2_key: string; name: string; mime: string }>();
    if (old) return { id: old.id, key: old.r2_key, name: old.name, mime: old.mime, kind: f.kind, preview_id: f.preview_id };
  }
  if ((f.file_size ?? 0) > MAX_FILE) return fail("Tệp quá lớn (tối đa 20MB qua Telegram).");
  const got = await downloadTg(c, f.file_id);
  if (typeof got === "string") return fail(got);
  const name = f.file_name ?? got.path.split("/").pop() ?? "file";
  const key = `${prefix || `in/${Date.now()}-`}${safeName(name)}`;
  const mime = f.mime_type && f.mime_type !== "application/octet-stream" ? f.mime_type : guessMime(name);
  const size = f.file_size ?? got.size ?? Number(got.res.headers.get("content-length") ?? 0);
  // Small files are buffered so voice/vision can use them right away; big ones stream straight to R2.
  let bytes: ArrayBuffer | undefined;
  if (size && size <= KEEP_IN_MEMORY) {
    bytes = await got.res.arrayBuffer();
    await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  } else {
    await c.env.FILES.put(key, got.res.body!, { httpMetadata: { contentType: mime } });
  }
  const r = await c.env.DB.prepare("INSERT INTO files(r2_key,name,mime,size,dir,chat_id,ts) VALUES(?,?,?,?,'in',?,?)")
    .bind(key, name, mime, bytes?.byteLength ?? size, owner, now()).run();
  return { id: r.meta.last_row_id as number, key, name, mime, kind: f.kind, bytes, preview_id: f.preview_id };
}

/** Send a stored file (R2) to the owner: photos as photos, everything else as documents. */
export async function sendStoredFile(c: Ctx, chat: string, fileId: number, caption = ""): Promise<boolean> {
  const row = await c.env.DB.prepare("SELECT r2_key,name,mime,size FROM files WHERE id=?")
    .bind(fileId).first<{ r2_key: string; name: string; mime: string; size: number }>();
  if (!row) return false;
  if (row.size > STREAM_ABOVE) return (await streamDocument(c, chat, row.r2_key, row.name, row.mime, caption)).ok;
  const obj = await c.env.FILES.get(row.r2_key);
  if (!obj) return false;
  const buf = await obj.arrayBuffer();
  const asPhoto = row.mime.startsWith("image/") && buf.byteLength < 10 * 1024 * 1024 && !/svg/.test(row.mime);
  const fd = new FormData();
  fd.append("chat_id", chat);
  if (caption) fd.append("caption", caption.slice(0, 1024));
  fd.append(asPhoto ? "photo" : "document", new Blob([buf], { type: row.mime }), row.name);
  const r = await tg(c, asPhoto ? "sendPhoto" : "sendDocument", fd);
  return r.ok;
}

export async function setWebhook(c: Ctx, origin: string, secret: string): Promise<TgResult> {
  return tg(c, "setWebhook", undefined, {
    url: `${origin}/tg/${secret}`,
    secret_token: secret,
    allowed_updates: ALLOWED_UPDATES,
  });
}
