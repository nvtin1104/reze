import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../src/api/index";
import { lifeApi } from "../src/api/life";
import { authed, makeAdminHash, passwordLogin } from "../src/auth";
import { handleUpdate, runJob } from "../src/bot";
import { retryInbox } from "../src/inbox";
import { sha256 } from "../src/utils";
import { makeCtx } from "./helpers";

/** A bot context whose Telegram calls are recorded; `fail` makes sendMessage throw. */
function bot(ai?: (i: any) => string) {
  const x = makeCtx(ai);
  Object.assign(x.c.env, { OWNER_CHAT_ID: "12345", BOT_TOKEN: "t" });
  const sent: string[] = [];
  const state = { fail: false };
  globalThis.fetch = (async (u: any, init: any) => {
    if (state.fail) throw new Error("cut off");
    if (String(u).endsWith("/sendMessage")) sent.push(JSON.parse(init.body).text);
    return new Response('{"ok":true,"result":{"message_id":1}}');
  }) as any;
  return { ...x, sent, state };
}
const msg = (id: number, text: string) => ({ update_id: id, message: { message_id: id, chat: { id: 12345, type: "private" }, from: { id: 12345 }, text } });
const expireLease = (db: any) => db.exec("UPDATE tg_inbox SET lease=0");

test("a message is stored first, handled once, then leaves the inbox", async () => {
  const { c, rows, sent } = bot();
  const work = await handleUpdate(c, msg(1, "chi 45k phở") as any);
  assert.equal(rows("SELECT update_id FROM tg_inbox").length, 1);
  await work!();
  assert.equal(await handleUpdate(c, msg(1, "chi 45k phở") as any), null); // Telegram sent it twice
  assert.deepEqual(rows("SELECT amount FROM expenses"), [{ amount: 45_000 }]);
  assert.equal(rows("SELECT update_id FROM tg_inbox").length, 0);
  assert.equal(sent.length, 1);
});

test("a message cut off before anything was written is finished by the cron", async () => {
  const { c, rows, db, sent } = bot();
  await handleUpdate(c, msg(1, "chi 45k phở") as any); // the work never runs
  await retryInbox(c, runJob);
  assert.equal(rows("SELECT id FROM expenses").length, 0); // still leased to the webhook
  expireLease(db);
  await retryInbox(c, runJob);
  assert.equal(rows("SELECT id FROM expenses").length, 1);
  assert.equal(rows("SELECT id FROM messages WHERE dir='in'").length, 1);
  assert.equal(sent.length, 1);
  assert.equal(rows("SELECT update_id FROM tg_inbox").length, 0);
});

test("a message cut off after the write is reported, not booked twice", async () => {
  const { c, rows, db, sent, state } = bot();
  const work = await handleUpdate(c, msg(1, "chi 45k phở") as any);
  state.fail = true; // Telegram can't be reached: the reply is lost
  await work!().catch(() => {});
  assert.equal(rows("SELECT id FROM expenses").length, 1);
  assert.equal(rows("SELECT update_id FROM tg_inbox").length, 1);
  state.fail = false;
  expireLease(db);
  await retryInbox(c, runJob);
  assert.equal(rows("SELECT id FROM expenses").length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /45\.000đ/);
  assert.equal(rows("SELECT id FROM messages WHERE dir='in'").length, 1);
});

for (const [text, table] of [["chi 45k phở", "expenses"], ["nạp 200k vào momo", "wallet_transfers"]]) {
  test(`cut off right after the money is saved: ${text}`, async () => {
    const { c, rows, db, sent } = bot();
    await handleUpdate(c, msg(1, text) as any);
    // The Worker dies at the moment the ledger transaction has committed: nothing after it runs.
    const real = c.env.DB.batch;
    let dead = false;
    const cut: any = { ...c, env: { ...c.env, DB: {
      prepare: (s: string) => { if (dead) throw new Error("dead"); return c.env.DB.prepare(s); },
      batch: async (s: any[]) => { const r = await real(s); dead = true; return r; },
    } } };
    globalThis.fetch = ((f) => (async (...a: any[]) => { if (dead) throw new Error("dead"); return (f as any)(...a); }) as any)(globalThis.fetch);
    await runJob(cut, { update_id: 1, body: JSON.stringify(msg(1, text)), tries: 0, logged: 0, done: "" }).catch(() => {});
    assert.equal(rows(`SELECT id FROM ${table}`).length, 1);
    dead = false;
    expireLease(db);
    await retryInbox(c, runJob);
    assert.equal(rows(`SELECT id FROM ${table}`).length, 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /ghi vào sổ rồi/);
  });
}

test("a message that keeps failing is given up with a notice", async () => {
  const { c, rows, db, sent } = bot();
  await handleUpdate(c, msg(1, "chi 45k phở") as any);
  for (let i = 0; i < 4; i++) {
    expireLease(db);
    await retryInbox(c, async () => { throw new Error("x"); });
  }
  assert.equal(rows("SELECT update_id FROM tg_inbox").length, 0);
  assert.match(sent.at(-1)!, /chi 45k phở/);
});

test("without the new table messages still work", async () => {
  const { c, rows, db } = bot();
  db.exec("DROP TABLE tg_inbox");
  await (await handleUpdate(c, msg(1, "chi 45k phở") as any))!();
  assert.equal(await handleUpdate(c, msg(1, "chi 45k phở") as any), null);
  assert.equal(rows("SELECT id FROM expenses").length, 1);
});

// ---------- web chat ----------

const post = (c: any, path: string, body?: unknown) => {
  const url = new URL(`http://x${path}`);
  return api(new Request(url, { method: "POST", body: JSON.stringify(body ?? {}) }), c, url);
};
const get = async (c: any, path: string) => {
  const url = new URL(`http://x${path}`);
  return (await api(new Request(url), c, url)).json() as Promise<any>;
};

test("web chat books money like Telegram does", async () => {
  const { c, rows } = makeCtx();
  const text = await (await post(c, "/api/messages", { text: "chi 45k phở", stream: true })).text();
  assert.match(text, /event: ai/);
  assert.deepEqual(rows("SELECT amount FROM expenses"), [{ amount: 45_000 }]);
  assert.deepEqual(rows("SELECT dir FROM messages ORDER BY id"), [{ dir: "in" }, { dir: "out" }]);
});

test("chat opens on the newest messages and pages back", async () => {
  const { c, db } = makeCtx();
  for (let i = 1; i <= 150; i++) db.exec(`INSERT INTO messages(chat_id,dir,text,ts) VALUES('1','in','m${i}',1)`);
  const a = await get(c, "/api/messages?before=latest");
  assert.deepEqual([a.messages[0].text, a.messages.at(-1).text, a.more], ["m91", "m150", true]);
  const b = await get(c, `/api/messages?before=${a.messages[0].id}`);
  assert.deepEqual([b.messages[0].text, b.messages.at(-1).text], ["m31", "m90"]);
  const z = await get(c, `/api/messages?before=${b.messages[0].id}`);
  assert.deepEqual([z.messages.length, z.more], [30, false]);
});

// ---------- login ----------

const req = (token: string, ip = "1.1.1.1") =>
  new Request("http://x/api/settings", { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": ip } });
const login = async (c: any, password: string, ip = "1.1.1.1") => {
  const r = await passwordLogin(new Request("http://x/api/auth/password", { method: "POST", headers: { "cf-connecting-ip": ip }, body: JSON.stringify({ password }) }), c);
  return { status: r.status, body: (await r.json()) as any };
};

test("the password becomes a session and old hashes are upgraded", async () => {
  const { c } = makeCtx();
  c.s.admin_hash = `salt:${await sha256("saltmat-khau-cu-1")}`;
  const r = await login(c, "mat-khau-cu-1");
  assert.equal(r.status, 200);
  assert.match(c.s.admin_hash, /^pbkdf2:/);
  assert.equal(await authed(req(r.body.token), c), "ok");
  assert.equal(await authed(req("mat-khau-cu-1"), c), "ok"); // the desktop app still sends it directly
  assert.equal(await authed(req("khac-hoan-toan"), c), "no");
});

test("guessing is stopped per address", async () => {
  const { c } = makeCtx();
  c.s.admin_hash = await makeAdminHash("mat-khau-moi-2");
  for (let i = 0; i < 10; i++) assert.equal((await login(c, `sai${i}`)).status, 403);
  assert.equal((await login(c, "mat-khau-moi-2")).status, 429);
  assert.equal((await login(c, "mat-khau-moi-2", "2.2.2.2")).status, 200);
});

test("/logout ends web sessions", async () => {
  const { c, sent } = bot();
  c.s.admin_hash = await makeAdminHash("mat-khau-moi-3");
  const { body } = await login(c, "mat-khau-moi-3");
  await (await handleUpdate(c, msg(9, "/logout") as any))!();
  assert.match(sent[0], /1 phiên/);
  assert.equal(await authed(req(body.token), c), "no");
});

// ---------- undo ----------

test("deleting can be undone, repayments and transfers on both sides", async () => {
  const { c, rows } = makeCtx();
  const call = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://x/api/life/${path}`);
    return (await lifeApi(new Request(url, { method, body: body ? JSON.stringify(body) : undefined }), c, url)).json() as Promise<any>;
  };
  const balances = () => rows("SELECT w.id, w.initial_balance - (SELECT COALESCE(SUM(amount),0) FROM expenses WHERE wallet_id=w.id AND deleted_ms IS NULL) + (SELECT COALESCE(SUM(amount),0) FROM wallet_transfers WHERE wallet_id=w.id AND deleted_ms IS NULL) b FROM wallets w");
  const debt = rows("SELECT id FROM wallets WHERE is_debt=1")[0].id;
  const paid = await call("POST", "pay-debt", { from_wallet_id: 1, to_wallet_id: debt, amount: 5000 });
  const moved = await call("POST", "transfers", { from_wallet_id: 1, to_wallet_id: 2, amount: 7000 });
  const before = balances();
  for (const path of [`expenses/${paid.expense.id}`, `transfers/${paid.transfers[0].id}`, `transfers/${moved.transfers[0].id}`]) {
    assert.equal((await call("DELETE", path)).ok, true, path);
    assert.notDeepEqual(balances(), before);
    assert.equal((await call("POST", `${path}/restore`)).ok, true, path);
    assert.deepEqual(balances(), before, path);
  }
});
