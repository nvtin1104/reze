import { tryManageMessage } from "./ai/actions";
import { transcribe } from "./ai/audio";
import { aiCommandReply, aiReply, deliverAiReply, notifyQuotaTg, replyManaged } from "./ai/chat";
import { afterReply } from "./ai/memory";
import { aiErrorText, isQuotaError } from "./ai/models";
import { handleReceiptEdit, handleReceiptFollowUp, handleReceiptImage } from "./ai/receipt";
import { isNoteCaption } from "./ai/receiptText";
import { describeImage } from "./ai/vision";
import { handleCallback, handleCommand, parseCommand } from "./commands";
import { Ctx, getS, hasAdmin, ownerId, setS, setupDone } from "./config";
import { acceptUpdate, doneSoFar, finish, Job, track } from "./inbox";
import { saveMsg } from "./messages";
import { downloadTg, ingestFile, Ingested, pickFile, sendTgText, TgMsg } from "./telegram";

export type Update = {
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

/**
 * Personal assistant: only the owner's private chat is ever accepted.
 * Returns the remaining work for a message that is now safely stored; run it after answering Telegram.
 */
export async function handleUpdate(c: Ctx, upd: Update): Promise<(() => Promise<void>) | null> {
  let owner = ownerId(c);

  // Setup window (non-IT wizard step 4): the first /start after the admin password exists claims the owner id.
  const m0 = upd.message;
  if (!owner && !setupDone(c) && hasAdmin(c) && m0?.chat.type === "private" && m0.from && /^\/start\b/.test(m0.text ?? "")) {
    await setS(c, "owner_chat_id", String(m0.chat.id));
    owner = String(m0.chat.id);
    await sendTgText(c, owner, "Đã liên kết bot với tài khoản của bạn. Cứ nhắn bình thường là được.", "system");
    return null;
  }
  if (!owner) return null;

  // Strictly personal: any other user, id or group is silently ignored - nothing stored, nothing sent.
  const cb = upd.callback_query;
  if (cb) {
    if (String(cb.from.id) !== owner || String(cb.message?.chat.id) !== owner) return null;
    return () => handleCallback(c, { id: cb.id, data: cb.data, message: cb.message && { message_id: cb.message.message_id, chat: cb.message.chat } });
  }
  const m = upd.message;
  if (!m) return null;
  if (m.chat.type !== "private" || String(m.chat.id) !== owner || String(m.from?.id) !== owner) return null;

  const job = await acceptUpdate(c, upd);
  if (!job) return null;
  const prune = c.env.DB.prepare("DELETE FROM processed_updates WHERE update_id < ?").bind(upd.update_id - 10000).run().catch(() => {});
  if (c.bg) c.bg(prune); else await prune;
  return () => runJob(c, job);
}

/** Handle an accepted message to the end; it leaves the inbox only then. */
export async function runJob(c: Ctx, job: Job): Promise<void> {
  const owner = ownerId(c);
  const m = (JSON.parse(job.body) as Update).message;
  if (!owner || !m) return finish(c, job);
  if (job.done) {
    // Cut off between the write and the reply: report it, never write it twice.
    await sendTgText(c, owner, job.done, "ai");
    return finish(c, job);
  }
  track(c, job);
  try {
    await handleMessage(c, owner, m, Boolean(job.logged));
  } catch (e) {
    console.error("message", job.update_id, e);
    await sendTgText(c, owner, (await doneSoFar(c, job)) || aiErrorText(e), "system");
  }
  await finish(c, job);
}

async function handleMessage(c: Ctx, owner: string, m: TgMsg, logged: boolean) {

  const own = pickFile(m);
  const got = await ingestFile(c, own, owner);
  // The file on this message could not be stored (owner already told why): don't act on its caption alone.
  if (got === false) return;
  const ingested = got;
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

  // /start (welcome + web login) — no chat history noise.
  if (cmd?.cmd === "start") {
    await handleCommand(c, owner, cmd.cmd, cmd.args);
    return;
  }

  // Photo + caption: vision description when auto_vision is on (chat context).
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

  if ((text || fileRow) && !logged) {
    await saveMsg(c, owner, "in", "telegram", text, fileRow);
    await c.logged?.();
  }

  // Slash manage aliases (/nap, /chi, /todo, /help, …).
  if (cmd) {
    const handled = await handleCommand(c, owner, cmd.cmd, cmd.args);
    if (handled) return;
  }

  // Image → OCR + AI verify → classify (giao dịch/ghi chú). Caption rõ ý → ghi luôn, không hỏi lại.
  if (ingested?.mime.startsWith("image/") && getS(c, "ai_enabled") === "1") {
    try {
      const preview = await imageForVision(c, ingested);
      const full = await readFile(c, ingested);
      const primary = preview || full;
      if (primary) {
        const handled = await handleReceiptImage(
          c,
          owner,
          primary,
          fileRow,
          text,
          full && preview && full.byteLength !== preview.byteLength ? full : null,
        );
        if (handled) {
          // Caption like "ghi chú giúp a" already consumed with the image — don't create an empty note from caption alone.
          await afterReply(c);
          return;
        }
      }
    } catch (e) {
      console.error("receipt", e);
      if (isQuotaError(e)) await notifyQuotaTg(c, owner).catch(() => {});
    }
    // Explicit caption + image but OCR failed above already replied; block empty note.create from caption.
    if (text && isNoteCaption(text)) {
      await sendTgText(
        c,
        owner,
        "Em chưa đọc rõ chữ trong ảnh. Anh gửi lại ảnh rõ hơn hoặc gõ nội dung giúp em nhé.",
        "system",
      );
      return;
    }
  }

  // While an image card waits: a correction ("50k", "ví tiền mặt") updates it,
  // a go-ahead ("ghi giùm em", "ok") saves it, and a reply to a bank SMS books that SMS.
  if (text && !ingested?.mime.startsWith("image/")) {
    const quoted = (m.reply_to_message?.text || m.reply_to_message?.caption || "").trim();
    try {
      const edited = await handleReceiptEdit(c, owner, text);
      if (edited) return;
      const followed = await handleReceiptFollowUp(c, owner, text, quoted);
      if (followed) {
        await afterReply(c);
        return;
      }
    } catch (e) {
      console.error("receipt follow", e);
      if (isQuotaError(e)) await notifyQuotaTg(c, owner).catch(() => {});
    }
  }

  // A file with no text gets no AI reply, so confirm it was saved instead of staying silent.
  if (!text && ingested) {
    const fallback = `Đã lưu tệp "${ingested.name}".`;
    const reply = await aiCommandReply(
      c,
      `Người dùng vừa gửi một tệp tin tên "${ingested.name}" mà không kèm lời nhắn. Tệp đã được lưu. Hãy báo ngắn gọn, tự nhiên.`,
      fallback,
    );
    await sendTgText(c, owner, reply, reply === fallback ? "system" : "ai");
    return;
  }

  if (!text) return;

  try {
    // Manage pipeline first: parse → (confirm) → execute real writes.
    const managed = await tryManageMessage(c, text);
    if (managed) {
      await replyManaged(c, owner, managed);
      await afterReply(c);
      return;
    }

    if (getS(c, "ai_enabled") === "1") {
      const reply = await aiReply(c);
      if (reply) {
        await deliverAiReply(c, owner, reply);
        await afterReply(c);
      }
    }
  } catch (e) {
    console.error("ai", e);
    if (isQuotaError(e)) return notifyQuotaTg(c, owner);
    throw e; // runJob tells the owner instead of staying silent
  }
}
