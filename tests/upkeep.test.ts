import assert from "node:assert/strict";
import { test } from "node:test";
import { tryManageMessage } from "../src/ai/actions";
import { reindexAll } from "../src/ai/rag";
import { setCategoryBudget, getLifeSummary } from "../src/life/stats";
import { addRecurring, runRecurring } from "../src/life/recurring";
import { localNowParts } from "../src/life/types";
import { deleteWallet } from "../src/life/wallets";
import { purgeNote } from "../src/notes";
import { streamDocument } from "../src/telegram";
import { makeCtx } from "./helpers";

test("a category limit warns when it is nearly used and when it is passed", async () => {
  const { c } = makeCtx();
  await setCategoryBudget(c, "Ăn uống", 100_000);
  const say = async (t: string) => (await tryManageMessage(c, t))!.facts;
  assert.doesNotMatch(await say("chi 45k phở"), /hạn mức/);
  assert.match(await say("chi 40k phở"), /còn 15\.000đ trong hạn mức 100\.000đ/);
  assert.match(await say("chi 45k phở"), /vượt hạn mức 30\.000đ/);
  assert.doesNotMatch(await say("chi 500k đổ xăng"), /hạn mức/);
  assert.equal((await getLifeSummary(c)).categories.find((x) => x.category === "Ăn uống")?.budget, 100_000);
  await setCategoryBudget(c, "Ăn uống", 0);
  assert.doesNotMatch(await say("chi 45k phở"), /hạn mức/);
});

test("a fixed expense is booked once in its month", async () => {
  const { c, rows, db } = makeCtx();
  const loc = localNowParts(c);
  await addRecurring(c, { description: "Tiền nhà", amount: 3_000_000, wallet_id: 1, day: Number(loc.date.slice(8)), category: "Nhà ở" });
  await Promise.all([runRecurring(c), runRecurring(c)]);
  await runRecurring(c);
  assert.deepEqual(rows("SELECT date, amount, category, source FROM expenses"), [{ date: loc.date, amount: 3_000_000, category: "Nhà ở", source: "recurring" }]);
  // The owner deletes this month's entry: it must not come back.
  db.exec("UPDATE expenses SET deleted_ms=1");
  await runRecurring(c);
  assert.equal(rows("SELECT id FROM expenses").length, 1);
  assert.equal((await deleteWallet(c, 1)).ok, false);
});

test("fixed expenses wait for their month and can be paused", async () => {
  const { c, rows, db } = makeCtx();
  await addRecurring(c, { description: "a", amount: 1000, wallet_id: 1, day: 1 });
  db.exec("UPDATE recurring_expenses SET start_month='2999-01'");
  await runRecurring(c);
  db.exec("UPDATE recurring_expenses SET start_month='2000-01', active=0");
  await runRecurring(c);
  assert.equal(rows("SELECT id FROM expenses").length, 0);
  db.exec("UPDATE recurring_expenses SET active=1");
  await runRecurring(c);
  assert.equal(rows("SELECT date FROM expenses")[0].date.slice(8), "01");
  await assert.rejects(addRecurring(c, { description: "a", amount: 1000, wallet_id: 1, day: 32 }));
  await assert.rejects(addRecurring(c, { description: "a", amount: 1000, wallet_id: 99, day: 1 }));
});

test("purging a note removes only the files nothing else uses", async () => {
  const { c, rows, db, deleted } = makeCtx();
  for (let i = 1; i <= 3; i++) db.exec(`INSERT INTO files(id,r2_key,name,dir,ts) VALUES(${i},'k${i}','f','out',1)`);
  db.exec("INSERT INTO notes(id,title,ts,updated_ts) VALUES(1,'a',1,1),(2,'b',1,1)");
  db.exec("INSERT INTO attachments(owner_type,owner_id,file_id) VALUES('note',1,1),('note',1,2),('note',2,2),('note',1,3)");
  db.exec("INSERT INTO messages(chat_id,dir,text,ts,file_id) VALUES('1','in','',1,3)");
  await purgeNote(c, 1);
  assert.deepEqual(deleted, ["k1"]);
  assert.deepEqual(rows("SELECT id FROM files").map((r) => r.id), [2, 3]);
});

test("a large file reaches Telegram as a valid form", async () => {
  const { c } = makeCtx();
  c.env.BOT_TOKEN = "t";
  const data = new Uint8Array(300_000).fill(7);
  let promised = 0;
  (globalThis as any).FixedLengthStream = class extends TransformStream { constructor(n: number) { super(); promised = n; } };
  c.env.FILES.get = async () => ({ size: data.length, body: new Blob([data]).stream() });
  let form: FormData | undefined, bytes = 0;
  globalThis.fetch = (async (_u: any, init: any) => {
    const buf = await new Response(init.body).arrayBuffer();
    bytes = buf.byteLength;
    form = await new Response(buf, { headers: init.headers }).formData();
    return new Response('{"ok":true}');
  }) as any;
  assert.equal((await streamDocument(c, "12345", "k", 'hóa "đơn".pdf', "application/pdf", "chào")).ok, true);
  assert.equal(bytes, promised);
  assert.equal(form!.get("chat_id"), "12345");
  assert.equal(form!.get("caption"), "chào");
  const f = form!.get("document") as File;
  assert.deepEqual([f.name, f.size], ["hóa _đơn_.pdf", data.length]);
});

test("re-indexing covers memories and lore, not only notes", async () => {
  const { c, db } = makeCtx();
  const stored: any[] = [];
  c.env.VECTORIZE = { upsert: async (v: any[]) => { stored.push(...v); }, deleteByIds: async () => {} };
  db.exec("INSERT INTO memories(text,vec,ts) VALUES('thích phở','',1)");
  db.exec("INSERT INTO notes(title,body,ts,updated_ts) VALUES('a','b',1,1)");
  c.s["lore_ver:reze"] = "1";
  await reindexAll(c);
  assert.deepEqual(stored.map((v) => v.metadata.kind).sort(), ["memory", "note"]);
  assert.equal(c.s["lore_ver:reze"], undefined);
});
