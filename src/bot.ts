import { transcribe } from "./ai/audio";
import { aiCommandReply, aiReply, notifyQuotaTg } from "./ai/chat";
import { afterReply } from "./ai/memory";
import { isQuotaError } from "./ai/models";
import { describeImage } from "./ai/vision";
import { handleCallback, handleCommand, HELP, parseCommand } from "./commands";
import { Ctx, getS, hasAdmin, ownerId, setS, setupDone } from "./config";
import { tryHandleNaturalLife } from "./life/ai";
import { saveMsg } from "./messages";
import { tryHandleNaturalNoteOrTodo } from "./natural";
import { downloadTg, ingestFile, Ingested, pickFile, sendTgText, TgMsg } from "./telegram";
import { now } from "./utils";

type Update = {
  update_id: number;
  message?: TgMsg;
  callback_query?: { id: string; from: { id: number }; data?: string; message?: TgMsg & { message_id: number } };
};

/** Bytes of an ingested file: kept from the download when small, otherwise read back from R2. */
async function readFile(c: Ctx, f: Ingested): Promise<ArrayBuffer | null> {
  if (f.bytes) return f.bytes;
  const o = await c.env.FILES.get(f.key);
  return o ? o.arrayBuffer() : null;
}

/** Image for the vision model: Telegram's ~1024px rendition when there is one (far fewer bytes to send). */
async function imageForVision(c: Ctx, f: Ingested): Promise<ArrayBuffer | null> {
  if (f.preview_id) {
    const got = await downloadTg(c, f.preview_id).catch(() => null);
    if (got && typeof got !== "string") return got.res.arrayBuffer();
  }
  return readFile(c, f);
}

/** Personal assistant: only the owner's private chat is ever accepted. */
export async function handleUpdate(c: Ctx, upd: Update) {
  let owner = ownerId(c);

  // Setup window (non-IT wizard step 4): the first /start after the admin password exists claims the owner id.
  const m0 = upd.message;
  if (!owner && !setupDone(c) && hasAdmin(c) && m0?.chat.type === "private" && m0.from && /^\/start\b/.test(m0.text ?? "")) {
    await setS(c, "owner_chat_id", String(m0.chat.id));
    owner = String(m0.chat.id);
    await sendTgText(c, owner, "Đã liên kết bot với tài khoản của bạn.\n\n" + HELP, "system");
    return;
  }
  if (!owner) return;

  // Strictly personal: any other user, id or group is silently ignored - nothing stored, nothing sent.
  const cb = upd.callback_query;
  if (cb) {
    if (String(cb.from.id) !== owner || String(cb.message?.chat.id) !== owner) return;
    await handleCallback(c, { id: cb.id, data: cb.data, message: cb.message && { message_id: cb.message.message_id, chat: cb.message.chat } });
    return;
  }
  const m = upd.message;
  if (!m) return;
  if (m.chat.type !== "private" || String(m.chat.id) !== owner || String(m.from?.id) !== owner) return;

  // Atomic per-update dedupe
  const ins = await c.env.DB.prepare("INSERT OR IGNORE INTO processed_updates(update_id,ts) VALUES(?,?)")
    .bind(upd.update_id, now()).run();
  if (!ins.meta.changes) return;
  const prune = c.env.DB.prepare("DELETE FROM processed_updates WHERE update_id < ?").bind(upd.update_id - 10000).run().catch(() => {});
  if (c.bg) c.bg(prune); else await prune;

  // Attachment on this message, or on the message it replies to (for /note /todo)
  const own = pickFile(m);
  const got = await ingestFile(c, own, owner);
  // The file on this message could not be stored (owner already told why): don't act on its caption alone.
  if (got === false) return;
  const ingested = got;
  const rep = !own && m.reply_to_message ? await ingestFile(c, pickFile(m.reply_to_message), owner) : null;
  const replied = rep || null;
  const fileRow = ingested?.id ?? null;

  let text = (m.text ?? m.caption ?? "").trim();
  const cmd = parseCommand(text);

  // Voice / audio -> text (audio model)
  let transcript = "";
  const audioFile = ingested && (ingested.kind === "voice" || ingested.kind === "audio") ? ingested : null;
  if (audioFile && getS(c, "auto_transcribe") === "1" && getS(c, "ai_enabled") === "1") {
    try {
      const buf = await readFile(c, audioFile);
      if (buf) transcript = await transcribe(c, buf);
    } catch (e) {
      console.error("transcribe", e);
      if (isQuotaError(e)) await notifyQuotaTg(c, owner).catch(() => {});
    }
  }
  if (transcript && !text) text = transcript;

  // Photo + question: let the chat model "see" it through a vision description (only when auto_vision is on).
  if (text && !cmd && ingested?.mime.startsWith("image/") && getS(c, "auto_vision") === "1" && getS(c, "ai_enabled") === "1") {
    try {
      const buf = await imageForVision(c, ingested);
      const desc = buf ? (await describeImage(c, buf)).trim() : "";
      if (desc) text = `${text}\n[Ảnh đính kèm: ${desc.slice(0, 500)}]`;
    } catch (e) {
      console.error("vision", e);
      if (isQuotaError(e)) await notifyQuotaTg(c, owner).catch(() => {});
    }
  }

  if (text || fileRow) await saveMsg(c, owner, "in", "telegram", text, fileRow);

  const fileIds = [ingested?.id, replied?.id].filter((x): x is number => !!x);

  if (cmd) {
    const img = ingested?.mime.startsWith("image/") ? ingested : replied?.mime.startsWith("image/") ? replied : null;
    const handled = await handleCommand(c, owner, cmd.cmd, cmd.args, {
      fileIds,
      transcript,
      replyText: m.reply_to_message?.text ?? m.reply_to_message?.caption,
      describe:
        img && getS(c, "auto_vision") === "1"
          ? async () => {
              const buf = await imageForVision(c, img);
              return buf ? describeImage(c, buf) : "";
            }
          : undefined,
    });
    if (handled) return;
  }
  if (cmd && !text.replace(/^\/\w+(@\w+)?/, "").trim()) return; // unknown bare command: ignore

  // A file with no text gets no AI reply, so confirm it was saved instead of staying silent.
  if (!text && ingested) {
    const fallback = `Đã lưu tệp "${ingested.name}".\nReply tin đó bằng /note hoặc /todo để đính kèm.`;
    const reply = await aiCommandReply(
      c,
      `Người dùng vừa gửi một tệp tin tên "${ingested.name}" mà không kèm lời nhắn. Tệp đã được lưu. Hãy báo ngắn gọn, tự nhiên và nhắc họ có thể reply tin nhắn đó bằng /note hoặc /todo nếu muốn đính kèm.`,
      fallback,
    );
    await sendTgText(c, owner, reply, reply === fallback ? "system" : "ai");
    return;
  }

  if (text && getS(c, "ai_enabled") === "1") {
    try {
      const fromPhoto = Boolean(ingested?.mime.startsWith("image/"));
      if (await tryHandleNaturalLife(c, owner, text, { fileId: ingested?.id ?? null, fromPhoto })) return;
      const nat = await tryHandleNaturalNoteOrTodo(c, text, fileIds);
      if (nat?.kind === "reply") {
        await sendTgText(c, owner, nat.text, "ai");
        return;
      }
      const reply = await aiReply(c);
      if (reply) {
        await sendTgText(c, owner, reply, "ai");
        await afterReply(c); // already inside waitUntil
      }
    } catch (e) {
      console.error("ai", e);
      if (isQuotaError(e)) await notifyQuotaTg(c, owner).catch((err) => console.error("quota notice", err));
    }
  }
}
