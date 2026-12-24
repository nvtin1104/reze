import { Ctx, ownerId } from "./config";
import { sendTgText } from "./telegram";
import { now } from "./utils";

// Accepted Telegram messages stay in `tg_inbox` until they are fully handled, so one that was cut off
// (the background time after a webhook answer is limited to 30s) is finished by the cron instead of being lost.

const WEBHOOK_LEASE = 60;
const CRON_LEASE = 15 * 60; // the longest a cron run can last
const MAX_TRIES = 3;

const BOOKED = "Khoản này em ghi vào sổ rồi, anh xem lại trong sổ giúp em nha.";

export type Job = { update_id: number; body: string; tries: number; logged: number; done: string; unsaved?: boolean };

/**
 * Remember the message and mark the update as seen, together. False = Telegram sent it before.
 * Without the inbox table (new code, migration not applied yet) the message is still handled, just not retried.
 */
export async function acceptUpdate(c: Ctx, upd: { update_id: number }): Promise<Job | null> {
  const seen = c.env.DB.prepare("INSERT OR IGNORE INTO processed_updates(update_id,ts) VALUES(?,?)").bind(upd.update_id, now());
  const job: Job = { update_id: upd.update_id, body: JSON.stringify(upd), tries: 0, logged: 0, done: "" };
  let fresh: number;
  try {
    // The inbox row goes first: it is only added for an update that has not been seen.
    const res = await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT OR IGNORE INTO tg_inbox(update_id,body,lease) SELECT ?1,?2,?3 WHERE NOT EXISTS (SELECT 1 FROM processed_updates WHERE update_id=?1)",
      ).bind(job.update_id, job.body, now() + WEBHOOK_LEASE),
      seen,
    ]);
    fresh = res[1].meta.changes ?? 0;
  } catch (e) {
    if (!/no such table: tg_inbox/i.test(String((e as Error)?.message ?? e))) throw e;
    job.unsaved = true;
    fresh = (await seen.run()).meta.changes ?? 0;
  }
  return fresh ? job : null;
}

/** Note what a job has already done, on `c`, while it runs. */
export function track(c: Ctx, job: Job) {
  const set = (sql: string, ...args: unknown[]) =>
    c.env.DB.prepare(`UPDATE tg_inbox SET ${sql} WHERE update_id=?`).bind(...args, job.update_id).run().then(() => {}, () => {});
  c.wrote = async (fact) => {
    job.done = [job.done, fact].filter(Boolean).join("\n");
    await set("done=?", job.done);
  };
  // Replaced by the full sentence (wrote) a moment later, unless the work is cut off in between.
  if (!job.unsaved) c.mark = () => [c.env.DB.prepare("UPDATE tg_inbox SET done=? WHERE update_id=? AND done=''").bind(BOOKED, job.update_id)];
  c.logged = async () => {
    job.logged = 1;
    await set("logged=1");
  };
}

/** What this job has written, also when it failed before it could say so. */
export const doneSoFar = async (c: Ctx, job: Job): Promise<string> =>
  job.done || ((await c.env.DB.prepare("SELECT done FROM tg_inbox WHERE update_id=?").bind(job.update_id)
    .first<{ done: string }>().catch(() => null))?.done ?? "");

export const finish = (c: Ctx, job: Job) =>
  c.env.DB.prepare("DELETE FROM tg_inbox WHERE update_id=?").bind(job.update_id).run().then(() => {}, () => {});

/** Cron: finish messages whose handling was cut off. */
export async function retryInbox(c: Ctx, run: (c: Ctx, job: Job) => Promise<void>) {
  const { results } = await c.env.DB.prepare("SELECT * FROM tg_inbox WHERE lease<? ORDER BY update_id LIMIT 5").bind(now()).all<Job>();
  for (const row of results) {
    // Claim it, so two overlapping cron runs never handle the same message.
    const got = await c.env.DB.prepare("UPDATE tg_inbox SET tries=tries+1, lease=? WHERE update_id=? AND tries=? AND lease<?")
      .bind(now() + CRON_LEASE, row.update_id, row.tries, now()).run();
    if (!got.meta.changes) continue;
    const job = { ...row, tries: row.tries + 1 };
    if (job.tries > MAX_TRIES) {
      const m = (JSON.parse(job.body) as { message?: { text?: string; caption?: string } }).message;
      const what = (m?.text ?? m?.caption ?? "").trim().slice(0, 80);
      await sendTgText(c, ownerId(c), `Em xử lý ${what ? `tin "${what}"` : "tin vừa rồi"} mấy lần chưa xong. Anh gửi lại giúp em nha.`, "system")
        .catch((e) => console.error("inbox notice", e));
      await finish(c, job);
      continue;
    }
    await run({ ...c }, job).catch((e) => console.error("inbox retry", job.update_id, e));
  }
}
