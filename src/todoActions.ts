import { aiCommandReply } from "./ai/chat";
import { aiParseTodo } from "./ai/parse";
import { Ctx, tzOffset } from "./config";
import { InlineKeyboard, sendTgText, tg } from "./telegram";
import { fmtLocal, parseWhen } from "./timeutil";
import { createTodo, updateTodo } from "./todos";
import { now } from "./utils";

/** True when the message looks like a reminder / todo request (not affection like "nhớ anh"). */
export function looksLikeReminder(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^\/todo\b/i.test(t)) return true;
  if (/\b(?:nhắc(?:\s*việc|\s*lại|\s*em|\s*anh|\s*mình|\s*tôi)?|đặt\s*(?:lịch|nhắc)|hẹn\s*(?:giờ|nhắc)|todo:)\b/i.test(t)) return true;
  // "nhớ giúp/nhớ làm/nhớ mai ..." but not "nhớ anh/em"
  if (/\bnhớ\s+(?:giúp|cho|làm|đi|mai|lúc|vào|\d)/i.test(t)) return true;
  return false;
}

async function sayTodo(c: Ctx, owner: string, fact: string, fallback: string, kb?: InlineKeyboard) {
  const text = await aiCommandReply(c, fact, fallback, { maxTokens: 280 });
  return sendTgText(c, owner, text, text === fallback ? "system" : "ai", kb);
}

/** Create a timed reminder from natural language or /todo args. */
export async function handleTodoInput(c: Ctx, owner: string, text: string): Promise<void> {
  const raw = text.replace(/^\/todo\b/i, "").trim() || text.trim();
  if (!raw) {
    await sayTodo(c, owner, "Người dùng muốn nhắc việc nhưng chưa nói rõ việc gì.", "Anh muốn nhắc việc gì, lúc nào?");
    return;
  }

  const off = tzOffset(c);
  let title = "";
  let when: number | null = null;

  const parsed = parseWhen(raw, now(), off);
  title = parsed.title.trim();
  when = parsed.when;

  if (!when || !title) {
    const ai = await aiParseTodo(c, raw).catch(() => null);
    if (ai?.title) title = title || ai.title;
    if (ai?.when) when = when ?? ai.when;
  }

  if (!title) {
    await sayTodo(c, owner, `Không rõ việc cần nhắc trong "${raw}". Hỏi lại ngắn.`, "Anh muốn nhắc việc gì ạ?");
    return;
  }

  if (!when) {
    // Open todo without cron reminder — still useful on web Today/Todos.
    const todo = await createTodo(c, { title, all_day: true, due_ts: null, remind_ts: null });
    const fallback = `Đã ghi việc #${todo.id}: ${todo.title} (chưa có giờ nhắc). Nói thêm giờ nếu muốn em nhắc qua Telegram.`;
    await sayTodo(
      c,
      owner,
      `Vừa tạo việc #${todo.id} "${todo.title}" nhưng chưa có giờ nhắc. Báo ngắn, hỏi giờ nếu cần.`,
      fallback,
    );
    return;
  }

  const todo = await createTodo(c, {
    title,
    due_ts: when,
    remind_ts: when,
    all_day: false,
  });
  const whenTxt = fmtLocal(when, off);
  const fallback = `Đã đặt nhắc #${todo.id}: ${todo.title} lúc ${whenTxt}.`;
  await sayTodo(
    c,
    owner,
    `Vừa đặt nhắc việc #${todo.id}: "${todo.title}" vào ${whenTxt}. Báo ngắn gọn, tự nhiên, giữ đúng #id và giờ.`,
    fallback,
  );
}

/** Inline buttons from reminder messages: t:d:<id>:o (done) / t:s:<id>:o (snooze +1h). */
export async function handleTodoCallback(
  c: Ctx,
  act: "d" | "s",
  id: number,
  msg?: { chat_id: number; message_id: number },
): Promise<string> {
  const edit = (text: string) =>
    msg ? tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text }).catch(() => {}) : Promise.resolve();

  if (act === "d") {
    const ok = await updateTodo(c, id, { done: true });
    if (!ok) {
      await edit("Không tìm thấy việc này.");
      return "Không tìm thấy";
    }
    await edit(`Đã xong #${id}.`);
    return "Đã xong";
  }

  const snoozeAt = now() + 3600;
  const ok = await updateTodo(c, id, { remind_ts: snoozeAt, due_ts: snoozeAt, done: false, all_day: false });
  if (!ok) {
    await edit("Không tìm thấy việc này.");
    return "Không tìm thấy";
  }
  const whenTxt = fmtLocal(snoozeAt, tzOffset(c));
  await edit(`Đã hoãn #${id} → nhắc lại lúc ${whenTxt}.`);
  return "Đã hoãn +1 giờ";
}
