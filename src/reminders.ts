import { aiCommandReply } from "./ai/chat";
import { listAttachments } from "./attachments";
import { Ctx, ownerId, setS, tzOffset } from "./config";
import { sendStoredFile, sendTgText } from "./telegram";
import { fmtLocal } from "./timeutil";
import { purgeNote } from "./notes";
import { purgeTodo, Todo } from "./todos";
import { now } from "./utils";

/** Cron (every minute): send Telegram reminders for due todos, exactly once each. */
export async function runReminders(c: Ctx) {
  const owner = ownerId(c);
  if (!owner || !c.dbOk) return;
  await purgeTombstones(c).catch((e) => console.error("purge", e));
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM todos WHERE deleted_ms IS NULL AND all_day=0 AND done=0 AND notified=0 AND remind_ts IS NOT NULL AND remind_ts<=? ORDER BY remind_ts LIMIT 20",
  ).bind(now()).all<Todo>();
  for (const t of results) {
    // Atomic claim so overlapping cron runs never double-send.
    const claim = await c.env.DB.prepare("UPDATE todos SET notified=1, mod_ms=? WHERE id=? AND notified=0").bind(Date.now(), t.id).run();
    if (!claim.meta.changes) continue;
    try {
      const when = t.due_ts ? ` (${fmtLocal(t.due_ts, tzOffset(c))})` : "";
      const fallback = `Nhắc việc #${t.id}: ${t.title}${when}${t.body ? "\n" + t.body : ""}`;
      const text = await aiCommandReply(
        c,
        `Đến giờ nhắc việc #${t.id}: "${t.title}"${when}.${t.body ? ` Chi tiết: ${t.body}` : ""} Hãy nhắc người dùng thật tự nhiên, đúng tính cách của bạn, nêu chính xác #${t.id}, tên việc và giờ (nếu có).`,
        fallback,
      );
      await sendTgText(c, owner, text, text === fallback ? "system" : "ai", [
        [
          { text: "Xong", callback_data: `t:d:${t.id}:o` },
          { text: "+1 giờ", callback_data: `t:s:${t.id}:o` },
        ],
      ]);
      for (const a of (await listAttachments(c, "todo", t.id)).slice(0, 3)) {
        await sendStoredFile(c, owner, a.id).catch((e) => console.error("reminder file", e));
      }
    } catch (e) {
      console.error("reminder", t.id, e);
      await c.env.DB.prepare("UPDATE todos SET notified=0, mod_ms=? WHERE id=?").bind(Date.now(), t.id).run(); // retry next minute
    }
  }
}

/** Tombstones older than 30 days are dropped for good (checked at most once an hour). */
async function purgeTombstones(c: Ctx) {
  const last = Number(c.s.last_purge || 0);
  if (Date.now() - last < 3600_000) return;
  await setS(c, "last_purge", String(Date.now()));
  const cutoff = Date.now() - 30 * 86400_000;
  for (const t of ["notes", "todos"] as const) {
    const { results } = await c.env.DB.prepare(`SELECT id FROM ${t} WHERE deleted_ms IS NOT NULL AND deleted_ms<? LIMIT 100`)
      .bind(cutoff).all<{ id: number }>();
    for (const r of results) await (t === "notes" ? purgeNote(c, r.id) : purgeTodo(c, r.id));
  }
}
