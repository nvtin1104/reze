import { handleLoginCallback, handleLoginStart } from "./login";
import { Ctx } from "./config";
import { handleLifeCallback } from "./life/ai";
import { sendTgText, tg } from "./telegram";
import { handleTodoCallback } from "./todoActions";

/** Splits "/cmd@bot args" into ["cmd", "args"]; null if not a command. */
export function parseCommand(text: string): { cmd: string; args: string } | null {
  const m = text.match(/^\/([a-zA-Z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  return m ? { cmd: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

/**
 * Only infrastructure command remains:
 * - /start → welcome after owner link
 * - /start login_<id> → Telegram web-login approval
 *
 * Chi tiêu / nhắc việc / ví đều đi qua chat tự nhiên (classify → action).
 */
export async function handleCommand(c: Ctx, owner: string, cmd: string, args: string): Promise<boolean> {
  if (cmd === "start") {
    const lm = args.match(/^login_([A-Za-z0-9]+)$/);
    if (lm) {
      await handleLoginStart(c, lm[1]);
      return true;
    }
    await sendTgText(
      c,
      owner,
      "Chào anh. Em ở đây — cứ nhắn tự nhiên: ghi chi, nhắc việc, xem ví… không cần gõ lệnh.",
      "system",
    );
    return true;
  }
  return false;
}

/** Inline-button presses: login, life confirmations, todo reminder actions. */
export async function handleCallback(
  c: Ctx,
  cb: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } },
) {
  const data = cb.data ?? "";
  const msg = cb.message && { chat_id: cb.message.chat.id, message_id: cb.message.message_id };

  const login = data.match(/^l:([ar]):([A-Za-z0-9]+)$/);
  if (login) {
    const text = await handleLoginCallback(c, login[1], login[2], msg);
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }

  const life = data.match(/^lfe:(ok|force|no):([A-Za-z0-9]+)$/);
  if (life) {
    const owner = String(cb.message?.chat.id ?? "");
    const text = await handleLifeCallback(c, owner, life[1], life[2], msg);
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }

  const todo = data.match(/^t:([ds]):(\d+)/);
  if (todo) {
    const text = await handleTodoCallback(c, todo[1] as "d" | "s", Number(todo[2]), msg);
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }

  await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id });
}
