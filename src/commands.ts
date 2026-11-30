import { handleLoginCallback, handleLoginStart } from "./login";
import { Ctx } from "./config";
import { sendTgText, tg } from "./telegram";

/** Splits "/cmd@bot args" into ["cmd", "args"]; null if not a command. */
export function parseCommand(text: string): { cmd: string; args: string } | null {
  const m = text.match(/^\/([a-zA-Z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  return m ? { cmd: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

/**
 * Only infrastructure commands remain:
 * - /start → welcome after owner link
 * - /start login_<id> → Telegram web-login approval flow
 */
export async function handleCommand(c: Ctx, owner: string, cmd: string, args: string): Promise<boolean> {
  if (cmd === "start") {
    const lm = args.match(/^login_([A-Za-z0-9]+)$/);
    if (lm) {
      await handleLoginStart(c, lm[1]);
      return true;
    }
    await sendTgText(c, owner, "Chào anh. Em ở đây, cứ nhắn bình thường là được.", "system");
    return true;
  }
  return false;
}

/** Inline-button presses used by Telegram login approval. */
export async function handleCallback(
  c: Ctx,
  cb: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } },
) {
  const lm = (cb.data ?? "").match(/^l:([ar]):([A-Za-z0-9]+)$/);
  if (lm) {
    const text = await handleLoginCallback(c, lm[1], lm[2], cb.message && { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }
  await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id });
}
