import { handleLoginCallback, handleLoginStart } from "./login";
import { Ctx } from "./config";
import {
  handleExpenseInput,
  handleLifeCallback,
  handleStatsInput,
  handleTransferInput,
  handleWalletInput,
} from "./life/ai";
import { lifeCommandOf, lifeEnabled } from "./life/route";
import { sendTgText, tg } from "./telegram";
import { handleTodoCallback, handleTodoInput } from "./todoActions";

/** Splits "/cmd@bot args" into ["cmd", "args"]; null if not a command. */
export function parseCommand(text: string): { cmd: string; args: string } | null {
  const m = text.match(/^\/([a-zA-Z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  return m ? { cmd: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

/**
 * Infrastructure + life/todo slash commands.
 * - /start → welcome / Telegram web-login
 * - /chi|/spend|/expense, /nap|/transfer|/topup, /vi|/wallet, /thongke|/stats
 * - /todo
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

  if (cmd === "todo") {
    await handleTodoInput(c, owner, args || "");
    return true;
  }

  const lifeKind = lifeCommandOf(cmd);
  if (lifeKind) {
    if (!lifeEnabled(c)) {
      await sendTgText(c, owner, "Module chi tiêu đang tắt (life_enabled).", "system");
      return true;
    }
    if (lifeKind === "expense") await handleExpenseInput(c, owner, args);
    else if (lifeKind === "transfer") await handleTransferInput(c, owner, args);
    else if (lifeKind === "wallet") await handleWalletInput(c, owner, args);
    else if (lifeKind === "stats") await handleStatsInput(c, owner, args);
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
