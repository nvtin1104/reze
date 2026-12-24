import { handleActionConfirmCallback, tryManageMessage } from "./ai/actions";
import { BotAction } from "./ai/actionTypes";
import { aiCommandReply, deliverAiReply, replyManaged } from "./ai/chat";
import { afterReply } from "./ai/memory";
import { executeAction } from "./ai/perform";
import { handleReceiptCallback } from "./ai/receipt";
import { Ctx } from "./config";
import { handleLoginCallback, handleLoginStart, revokeSessions } from "./login";
import { sendTgText, tg } from "./telegram";

/** Splits "/cmd@bot args" into ["cmd", "args"]; null if not a command. */
export function parseCommand(text: string): { cmd: string; args: string } | null {
  const m = text.match(/^\/([a-zA-Z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  return m ? { cmd: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

const HELP_TEXT =
  "Em quản lý được qua chat hoặc lệnh:\n"
  + "• Tiền: \"thêm 500k vào tiền mặt\", \"chi 45k phở\", \"chuyển 100k từ tiền mặt sang momo\", \"trả nợ VTS 500k bằng tiền mặt\", \"số dư\"\n"
  + "• Việc: \"nhắc mai 9h gọi khách\", \"việc\" / \"todo\"\n"
  + "• Ghi chú: \"ghi chú wifi | pass 123\"\n"
  + "• Trí nhớ: \"nhớ: anh thích cà phê\", \"quên: …\"\n"
  + "• Lệnh tắt: /nap /chi /spend /transfer /vi /todo /note /remember /forget /copy /help\n"
  + "• /logout: đăng xuất web trên mọi thiết bị\n"
  + "Xóa khoản chi hoặc ví sẽ hỏi xác nhận (trả lời có/không).";

/**
 * /start (welcome + web login) and thin slash aliases that map into the manage pipeline.
 * Natural-language manage is handled in bot.ts via tryManageMessage.
 */
export async function handleCommand(c: Ctx, owner: string, cmd: string, args: string): Promise<boolean> {
  if (cmd === "start") {
    const lm = args.match(/^login_([A-Za-z0-9]+)$/);
    if (lm) {
      await handleLoginStart(c, lm[1]);
      return true;
    }
    await sendTgText(c, owner, "Chào anh. Em ở đây — nhắn bình thường hoặc /help để xem em làm được gì.", "system");
    return true;
  }

  if (cmd === "logout") {
    const n = await revokeSessions(c);
    await sendTgText(c, owner, n ? `Đã đăng xuất ${n} phiên web. Muốn vào lại thì đăng nhập mới nha.` : "Không có phiên web nào đang mở.", "system");
    return true;
  }

  if (cmd === "help") {
    const reply = await aiCommandReply(
      c,
      "Hãy giới thiệu ngắn gọn khả năng quản lý của em cho anh Tín, dựa trên danh sách sau (đừng thêm tính năng không có):\n" + HELP_TEXT,
      HELP_TEXT,
    );
    await deliverAiReply(c, owner, reply);
    return true;
  }

  const synthetic = slashToText(cmd, args);
  if (synthetic === null) return false;

  // Read-only shortcuts (số dư / list việc) run immediately; writes go through confirm.
  const direct = slashToAction(cmd, args);
  if (direct) {
    const outcome = await executeAction(c, direct);
    const reply = await aiCommandReply(
      c,
      `Vừa thực hiện lệnh /${cmd}. Kết quả thật (bám sát, không bịa):\n${outcome.fact}`,
      outcome.fact,
    );
    await deliverAiReply(c, owner, reply);
    await afterReply(c);
    return true;
  }

  const managed = await tryManageMessage(c, synthetic);
  if (!managed) {
    await sendTgText(c, owner, "Em chưa hiểu lệnh này. Thử /help nhé.", "system");
    return true;
  }

  await replyManaged(c, owner, managed);
  await afterReply(c);
  return true;
}

/** Map slash cmd → natural phrase for the manage pipeline. null = not a manage command. */
function slashToText(cmd: string, args: string): string | null {
  switch (cmd) {
    case "nap":
    case "topup":
      return args ? `nạp ${args}` : "nạp";
    case "chi":
    case "spend":
    case "expense":
      return args ? `chi ${args}` : "chi";
    case "transfer":
      return args ? `chuyển ${args}` : "chuyển";
    case "vi":
    case "wallet":
    case "stats":
    case "thongke":
      return args ? `số dư ${args}` : "số dư";
    case "todo":
      return args ? `nhắc ${args}` : "danh sách việc";
    case "checktodo":
      return args ? `danh sách việc ${args}` : "danh sách việc";
    case "note":
      return args ? `ghi chú ${args}` : null;
    case "checknote":
      return args ? `tìm ghi chú ${args}` : "ghi chú";
    case "remember":
    case "memory":
      return args ? `nhớ: ${args}` : null;
    case "forget":
      return args ? `quên: ${args}` : null;
    case "copy":
    case "coppy":
    case "clip":
      return args ? `copy ${args}` : null;
    default:
      return null;
  }
}

function slashToAction(cmd: string, args: string): BotAction | null {
  if ((cmd === "vi" || cmd === "wallet" || cmd === "stats" || cmd === "thongke") && !args) {
    return { type: "life.summary" };
  }
  if ((cmd === "todo" || cmd === "checktodo") && !args) {
    return { type: "todo.list", filter: "open" };
  }
  return null;
}

/** Inline buttons: web-login approval + receipt record choices. */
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

  // Card buttons answer the tap first (so the button stops spinning), then write and reword the card.
  let answered = false;
  const answer = async (text: string) => {
    if (answered) return;
    answered = true;
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text }).catch(() => {});
  };

  const receipt = data.match(/^rx:([ynboa]):([A-Za-z0-9_-]+)$/);
  if (receipt) {
    await answer(await handleReceiptCallback(c, receipt[1], receipt[2], msg, answer));
    return;
  }

  const actionConfirm = data.match(/^ax:([yn])$/);
  if (actionConfirm) {
    await answer(await handleActionConfirmCallback(c, actionConfirm[1] as "y" | "n", msg, answer));
    return;
  }

  await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id });
}
