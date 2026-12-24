import assert from "node:assert/strict";
import { test } from "node:test";
import { tryManageMessage } from "../src/ai/actions";
import { aiParseNote } from "../src/ai/parse";
import { lifeApi } from "../src/api/life";
import { syncApi } from "../src/api/sync";
import { listNotes } from "../src/notes";
import { runReminders } from "../src/reminders";
import { nextOccurrence, parseWhen } from "../src/timeutil";
import { createTodo, listTodos, updateTodo } from "../src/todos";
import { makeCtx } from "./helpers";

const HOUR = 3600;
const DAY = 86400;
const nowSec = () => Math.floor(Date.now() / 1000);

async function call(c: any, handler: typeof lifeApi, path: string, method = "GET", body?: unknown) {
  const url = new URL(`http://x${path}`);
  const r = await handler(new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }), c, url);
  return { status: r.status, body: (await r.json()) as any };
}

// ---------- D1's 100 parameter limit ----------

test("lists longer than 100 rows load", async () => {
  const { c, db } = makeCtx();
  for (let i = 0; i < 130; i++) {
    db.exec("INSERT INTO notes(title,ts,updated_ts) VALUES('n',1,1)");
    db.exec("INSERT INTO todos(title,ts) VALUES('t',1)");
  }
  db.exec("INSERT INTO files(r2_key,name,mime,size,dir,chat_id,ts) VALUES('k','a.png','image/png',1,'out','1',1)");
  db.exec("INSERT INTO attachments(owner_type,owner_id,file_id) VALUES('note',130,1)");
  const notes = await listNotes(c);
  assert.equal(notes.length, 130);
  assert.deepEqual(notes.find((n) => n.id === 130)?.images, [{ id: 1, name: "a.png" }]);
  assert.equal((await listTodos(c, "all")).length, 130);
});

test("sync pages through many rows, even when they share a timestamp", async () => {
  const { c, db } = makeCtx();
  for (let i = 0; i < 700; i++) db.exec("INSERT INTO notes(title,ts,updated_ts,mod_ms) VALUES('n',1,1,5)");
  for (let i = 0; i < 10; i++) db.exec("INSERT INTO notes(title,ts,updated_ts,mod_ms) VALUES('n',1,1,9)");
  const seen = new Set<number>();
  let since = 0;
  for (let page = 0; ; page++) {
    assert.ok(page < 5, "sync never ends");
    const { body } = await call(c, syncApi, `/api/sync?since=${since}`);
    for (const n of body.notes) seen.add(n.id);
    since = body.next_since;
    if (!body.more) break;
  }
  assert.equal(seen.size, 710);
});

// ---------- repeating todos & reminders ----------

test("a repeating todo finished early moves to the next day and keeps its lead time", async () => {
  const { c, rows } = makeCtx();
  const due = nowSec() + 3 * HOUR;
  const t = await createTodo(c, { title: "a", due_ts: due, remind_ts: due - HOUR, repeat: "daily" });
  await updateTodo(c, t.id, { done: true });
  assert.deepEqual(rows("SELECT due_ts, remind_ts, done FROM todos"), [{ due_ts: due + DAY, remind_ts: due + DAY - HOUR, done: 0 }]);
});

test("weekday repeats skip the weekend", () => {
  const fri = Date.UTC(2026, 11, 25, 2) / 1000; // Friday 09:00 local
  assert.equal(nextOccurrence(fri, "weekdays", fri - HOUR, 7), fri + 3 * DAY);
  assert.equal(nextOccurrence(fri, "weekdays", fri + 10 * DAY, 7), fri + 11 * DAY); // Monday 04/01 has 09:00 still ahead? no: Tuesday
});

test("saving a todo without changing its time keeps the reminder", async () => {
  const { c, rows } = makeCtx();
  const due = Math.floor(nowSec() / 60) * 60 + 5 * HOUR + 59;
  const t = await createTodo(c, { title: "a", due_ts: due, remind_ts: due - 2 * HOUR });
  await updateTodo(c, t.id, { title: "b", due_ts: due - 59 }); // the editor drops the seconds
  assert.deepEqual(rows("SELECT title, due_ts, remind_ts FROM todos"), [{ title: "b", due_ts: due, remind_ts: due - 2 * HOUR }]);
  await updateTodo(c, t.id, { due_ts: due + HOUR });
  assert.equal(rows("SELECT remind_ts r FROM todos")[0].r, due + HOUR);
});

async function remind(c: any): Promise<string[]> {
  Object.assign(c.env, { OWNER_CHAT_ID: "12345", BOT_TOKEN: "t" });
  c.s.ai_enabled = "0";
  const sent: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: any, init: any) => {
    sent.push(JSON.parse(init.body).text);
    return new Response('{"ok":true,"result":{"message_id":1}}');
  }) as any;
  try { await runReminders(c); } finally { globalThis.fetch = real; }
  return sent;
}

test("archived todos are not reminded", async () => {
  const { c } = makeCtx();
  const a = await createTodo(c, { title: "cất", due_ts: nowSec() - 60 });
  await createTodo(c, { title: "còn", due_ts: nowSec() - 60 });
  await updateTodo(c, a.id, { archived: true });
  const sent = await remind(c);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /còn/);
});

test("a missed repeating todo reminds again on its next turn, once", async () => {
  const { c, rows, db } = makeCtx();
  const due = nowSec() - DAY - 60;
  await createTodo(c, { title: "uống thuốc", due_ts: due, repeat: "daily" });
  db.exec("UPDATE todos SET notified=1");
  assert.equal((await remind(c)).length, 1);
  assert.equal(rows("SELECT due_ts d FROM todos")[0].d, due + DAY);
  assert.equal((await remind(c)).length, 0);
});

test("late hours", () => {
  const noon = Date.UTC(2026, 11, 24, 5) / 1000; // 24/12 12:00 local
  const at = (s: string) => new Date((parseWhen(s, noon, 7).when! + 7 * HOUR) * 1000).toISOString().slice(5, 16);
  assert.equal(at("11h đêm nay uống thuốc"), "12-24T23:00");
  assert.equal(at("11h đêm uống thuốc"), "12-24T23:00");
  assert.equal(at("12h đêm nay ngủ"), "12-25T00:00");
  assert.equal(at("2h đêm nay xem bóng"), "12-25T02:00");
  assert.equal(at("1h đêm mai xem bóng"), "12-25T01:00");
  assert.equal(at("12h trưa mai ăn"), "12-25T12:00");
  assert.equal(parseWhen("24h mai họp", noon, 7).when, null);
});

test("an old todo is found by its number", async () => {
  const { c, rows } = makeCtx(() => '{"actions":[{"type":"todo.done","id":1}]}');
  for (let i = 0; i < 60; i++) await createTodo(c, { title: `t${i}` });
  await tryManageMessage(c, "cập nhật việc số 1 xong");
  assert.equal(rows("SELECT done FROM todos WHERE id=1")[0].done, 1);
});

// ---------- wallets & ledger ----------

test("an unknown wallet is asked about, then a short reply completes it", async () => {
  const { c, rows } = makeCtx();
  const r = await tryManageMessage(c, "rút 200k từ ví tiết kiệm");
  assert.equal(r?.outcomes[0].status, "need_info");
  assert.match(r!.facts, /tiết kiệm/i);
  assert.equal(rows("SELECT id FROM wallet_transfers").length, 0);
  assert.equal(rows("SELECT id FROM wallets").length, 5);
  await tryManageMessage(c, "momo");
  assert.deepEqual(rows("SELECT t.amount a, w.name w FROM wallet_transfers t JOIN wallets w ON w.id=t.wallet_id"), [{ a: -200_000, w: "Ví điện tử" }]);
});

test("a transfer from an unknown wallet writes nothing", async () => {
  const { c, rows } = makeCtx();
  await tryManageMessage(c, "chuyển 100k từ ví tiết kiệm sang momo");
  assert.equal(rows("SELECT id FROM wallet_transfers").length, 0);
  await tryManageMessage(c, "tiền mặt");
  assert.deepEqual(rows("SELECT amount a FROM wallet_transfers ORDER BY id").map((x) => x.a), [-100_000, 100_000]);
});

test("the API refuses entries that would corrupt the ledger", async () => {
  const { c, rows } = makeCtx();
  const ok = { description: "x", amount: 1000, wallet_id: 1 };
  for (const bad of [{ date: "31/12" }, { date: "2026-02-31" }, { amount: "abc" }, { amount: -5 }, { wallet_id: 99 }, { time: "25:00" }]) {
    assert.equal((await call(c, lifeApi, "/api/life/expenses", "POST", { ...ok, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call(c, lifeApi, "/api/life/wallets/1", "PUT", { actual_balance: "abc" })).status, 400);
  assert.equal((await call(c, lifeApi, "/api/life/transfers", "POST", { amount: 1000, to_wallet_id: 99 })).status, 400);
  assert.equal((await call(c, lifeApi, "/api/life/transfers", "POST", { amount: 1000 })).status, 400);
  assert.equal(rows("SELECT id FROM expenses").length + rows("SELECT id FROM wallet_transfers").length, 0);
  assert.equal((await call(c, lifeApi, "/api/life/expenses", "POST", { ...ok, date: "2026-12-24", time: "09:30" })).status, 200);
});

test("renaming the default wallet keeps it the default", async () => {
  const { c, rows } = makeCtx();
  c.s.life_default_wallet = "Thẻ";
  await call(c, lifeApi, "/api/life/wallets/3", "PUT", { name: "Visa" });
  await tryManageMessage(c, "chi 45k phở");
  assert.equal(rows("SELECT wallet_id w FROM expenses")[0].w, 3);
});

for (const [msg, cat] of [
  ["chi 90k bữa trưa", "Ăn uống"], ["chi 50k trưa", "Ăn uống"], ["chi 90k đi với tụi nhỏ", "Khác"],
  ["chi 30k mua sách", "Học tập"], ["chi 30k rửa sạch nhà", "Rửa sạch nhà"], ["chi 20k gửi xe", "Di chuyển"], ["chi 200k đồ cho bé", "Đồ bé"],
] as const) {
  test(`category: ${msg}`, async () => {
    const { c, rows } = makeCtx();
    await tryManageMessage(c, msg);
    assert.equal(rows("SELECT category FROM expenses")[0].category, cat);
  });
}

// ---------- AI answers ----------

test("answers that arrive as parsed JSON are used", async () => {
  const actions = makeCtx((() => ({ actions: [{ type: "todo.create", title: "gọi mẹ" }] })) as any);
  await tryManageMessage(actions.c, "cập nhật giúp em thêm một việc là gọi mẹ nha");
  assert.equal(actions.rows("SELECT title FROM todos")[0].title, "gọi mẹ");
  const note = makeCtx((() => ({ title: "Đi chợ", kind: "checklist", items: ["sữa", "trứng"] })) as any);
  assert.equal((await aiParseNote(note.c, "mua sữa, trứng")).body, "- [ ] sữa\n- [ ] trứng");
});
