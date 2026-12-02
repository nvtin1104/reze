import { Ctx, tzOffset } from "./config";
import { tg } from "./telegram";
import { fmtLocal } from "./timeutil";
import { updateTodo } from "./todos";
import { now } from "./utils";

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
