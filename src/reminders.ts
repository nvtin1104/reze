import { aiCommandReply } from "./ai/chat";
import { listAttachments } from "./attachments";
import { Ctx, ownerId, setS, tzOffset } from "./config";
import { sendStoredFile, sendTgText } from "./telegram";
import { fmtLocal, nextOccurrence } from "./timeutil";
import { purgeNote } from "./notes";
import { purgeTodo, Todo } from "./todos";
import { now } from "./utils";

/** Cron (every minute): send Telegram reminders for due todos, exactly once each. */
export async function runReminders(c: Ctx) {
  const owner = ownerId(c);
  if (!owner || !c.dbOk) return;
  await purgeTombstones(c).catch((e) => console.error("purge", e));
  await rollMissed(c).catch((e) => console.error("roll repeats", e));
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM todos WHERE deleted_ms IS NULL AND archived=0 AND all_day=0 AND done=0 AND notified=0 AND remind_ts IS NOT NULL AND remind_ts<=? ORDER BY remind_ts LIMIT 20",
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
      // Text-only notice; complete/snooze on web (Todos / Today).
      await sendTgText(c, owner, text, text === fallback ? "system" : "ai");
      for (const a of (await listAttachments(c, "todo", t.id)).slice(0, 3)) {
        await sendStoredFile(c, owner, a.id).catch((e) => console.error("reminder file", e));
      }
    } catch (e) {
      console.error("reminder", t.id, e);
      await c.env.DB.prepare("UPDATE todos SET notified=0, mod_ms=? WHERE id=?").bind(Date.now(), t.id).run(); // retry next minute
    }
  }
}

/** A repeating todo that was reminded but never ticked off moves on when its next turn comes, and reminds again. */
async function rollMissed(c: Ctx) {
  const t0 = now();
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM todos WHERE deleted_ms IS NULL AND archived=0 AND all_day=0 AND done=0 AND notified=1 AND repeat<>'none' AND due_ts<=? LIMIT 50",
  ).bind(t0).all<Todo>();
  for (const t of results) {
    const lead = Math.max(0, t.due_ts! - (t.remind_ts ?? t.due_ts!));
    let due = t.due_ts!;
    for (let i = 0; i < 1000; i++) {
      const next = nextOccurrence(due, t.repeat, due, tzOffset(c));
      if (!next || next - lead > t0) break;
      due = next;
    }
    if (due === t.due_ts) continue;
    await c.env.DB.prepare("UPDATE todos SET due_ts=?, remind_ts=?, notified=0, mod_ms=? WHERE id=? AND notified=1")
      .bind(due, due - lead, Date.now(), t.id).run();
  }
}

/** Tombstones older than 30 days are dropped for good (checked at most once an hour). */
async function purgeTombstones(c: Ctx) {
  const last = Number(c.s.last_purge || 0);
  if (Date.now() - last < 3600_000) return;
  await setS(c, "last_purge", String(Date.now()));
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM sessions WHERE expires<?").bind(t),
    c.env.DB.prepare("DELETE FROM login_requests WHERE created<?").bind(t - 86400),
    c.env.DB.prepare("DELETE FROM auth_attempts WHERE since<?").bind(t - 86400),
  ]).catch((e) => console.error("purge sessions", e));
  const cutoff = Date.now() - 30 * 86400_000;
  for (const t of ["notes", "todos"] as const) {
    const { results } = await c.env.DB.prepare(`SELECT id FROM ${t} WHERE deleted_ms IS NOT NULL AND deleted_ms<? LIMIT 100`)
      .bind(cutoff).all<{ id: number }>();
    for (const r of results) await (t === "notes" ? purgeNote(c, r.id) : purgeTodo(c, r.id));
  }
}
