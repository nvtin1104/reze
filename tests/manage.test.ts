import assert from "node:assert/strict";
import { test } from "node:test";
import { tryManageMessage } from "../src/ai/actions";
import { resolveDate } from "../src/ai/money";
import { normalizeManageText } from "../src/ai/typo";
import { createExpenses } from "../src/life/expenses";
import { parseWhen } from "../src/timeutil";
import { makeCtx } from "./helpers";

const DAY = 86400;
const localDate = (shift = 0) => new Date((Math.floor(Date.now() / 1000) + 7 * 3600 + shift * DAY) * 1000).toISOString().slice(0, 10);
const EXP = "SELECT e.date, e.description d, e.amount a, w.name w, e.category cat FROM expenses e JOIN wallets w ON w.id=e.wallet_id WHERE deleted_ms IS NULL ORDER BY e.id";
const MOVES = "SELECT t.amount a, w.name w, t.date FROM wallet_transfers t JOIN wallets w ON w.id=t.wallet_id ORDER BY t.id";

async function say(text: string, ai?: (i: any) => string) {
  const x = makeCtx(ai);
  const r = await tryManageMessage(x.c, text);
  return { ...x, r, exp: x.rows(EXP), moves: x.rows(MOVES) };
}

// ---------- reminders & free text ----------

for (const [msg, title, day, hm] of [
  ["nhắc mai 9h gọi khách", "gọi khách", 1, "09:00"],
  ["nhắc anh 9h sáng mai gọi khách", "gọi khách", 1, "09:00"],
  ["Nhắc mai 9h gọi khách", "gọi khách", 1, "09:00"],
  ["todo: mai 9h gọi khách", "gọi khách", 1, "09:00"],
  ["nhắc ngày mai 9h họp", "họp", 1, "09:00"],
  ["nhac mai 9h goi khach", "goi khach", 1, "09:00"],
  ["nhắc tối mai đi ăn với mẹ", "đi ăn với mẹ", 1, "19:00"],
  ["nhac 8h toi mai uong thuoc", "uong thuoc", 1, "20:00"],
  ["nhắc mai 9h chuyển 100k từ tiền mặt sang momo", "chuyển 100k từ tiền mặt sang momo", 1, "09:00"],
] as const) {
  test(`reminder: ${msg}`, async () => {
    const { rows, exp, moves } = await say(msg);
    const [t] = rows("SELECT title, strftime('%Y-%m-%d %H:%M', due_ts+25200, 'unixepoch') due FROM todos");
    assert.deepEqual(t, { title, due: `${localDate(day)} ${hm}` });
    assert.equal(exp.length + moves.length, 0);
  });
}

test("today reminders keep their words", () => {
  const noon = Date.UTC(2026, 11, 16, 5) / 1000; // 12:00 local
  assert.deepEqual(parseWhen("20h tối nay uống thuốc", noon, 7), { title: "uống thuốc", when: noon + 8 * 3600 });
  assert.deepEqual(parseWhen("15h hôm nay họp", noon, 7), { title: "họp", when: noon + 3 * 3600 });
});

test("notes keep the owner's own words and lines", async () => {
  const { rows } = await say("ghi chú mai mua cho mẹ hai hộp bánh\n- sữa");
  const [n] = rows("SELECT title, body FROM notes");
  assert.equal([n.title, n.body].join("\n"), "mai mua cho mẹ hai hộp bánh\n- sữa");
});

test("typo fixer leaves real words alone, still fixes verbs", () => {
  for (const s of ["mai cho mẹ hai hộp bánh", "tối nay kể chuyện", "chuyến xe sáng nay", "thèm phở quá", "ăn no rồi"]) {
    assert.equal(normalizeManageText(s), s);
  }
  assert.equal(normalizeManageText("chuyen 100k tu tien mat sang momo"), "chuyển 100k từ tiền mặt sang momo");
  assert.equal(normalizeManageText("chuyền 100k vao ngan hang"), "chuyển 100k vào ngân hàng");
  assert.equal(normalizeManageText("nap 2 triệu rưỡi vao tien mat"), "nạp 2 triệu rưỡi vào tiền mặt");
});

// ---------- money in ----------

for (const [msg, a, w] of [
  ["nhận lương 15tr", 15_000_000, "Tiền mặt"],
  ["lương tháng này 15tr", 15_000_000, "Tiền mặt"],
  ["nhan luong 15tr", 15_000_000, "Tiền mặt"],
  ["bạn trả anh 200k", 200_000, "Tiền mặt"],
  ["bạn trả nợ anh 200k", 200_000, "Tiền mặt"],
  ["bán đồ cũ được 500k", 500_000, "Tiền mặt"],
  ["mẹ cho 1tr", 1_000_000, "Tiền mặt"],
  ["mẹ chuyển 1tr vào ngân hàng", 1_000_000, "Chuyển khoản"],
] as const) {
  test(`income: ${msg}`, async () => {
    const { exp, moves } = await say(msg);
    assert.equal(exp.length, 0);
    assert.deepEqual(moves, [{ a, w, date: localDate() }]);
  });
}

// ---------- not a transaction ----------

for (const msg of [
  "anh đang có 500k trong ví", "cái áo này giá 300k đẹp quá em", "anh thích iphone 30tr quá",
  "mai anh mua áo 300k", "mua áo 300k được không em", "áo 250k và quần 300k cái nào đẹp hơn",
]) {
  test(`chat only: ${msg}`, async () => {
    // Even an over-eager model must not book these.
    const { r, exp, moves } = await say(msg, () => '{"actions":[{"type":"expense.create","amount":1000}]}');
    assert.equal(r, null);
    assert.equal(exp.length + moves.length, 0);
  });
}

// ---------- spending ----------

for (const [msg, want] of [
  ["chi 45k phở", [[45_000, "phở", "Tiền mặt", 0]]],
  ["chi 45 ăn phở", [[45_000, "ăn phở", "Tiền mặt", 0]]],
  ["10k tiền mua nước", [[10_000, "mua nước", "Tiền mặt", 0]]],
  ["hết 20k gửi xe", [[20_000, "gửi xe", "Tiền mặt", 0]]],
  ["mua sua cho con 200k", [[200_000, "sua cho con", "Tiền mặt", 0]]],
  ["cho bà bán vé số 10k", [[10_000, "cho bà bán vé số", "Tiền mặt", 0]]],
  ["vừa mua áo giá 300k", [[300_000, "mua áo giá", "Tiền mặt", 0]]],
  ["cho mẹ 1tr", [[1_000_000, "cho mẹ", "Tiền mặt", 0]]],
  ["cafe 35k, phở 50k", [[35_000, "cafe", "Tiền mặt", 0], [50_000, "phở", "Tiền mặt", 0]]],
  ["chi 45k phở và 20k gửi xe", [[45_000, "phở", "Tiền mặt", 0], [20_000, "gửi xe", "Tiền mặt", 0]]],
  ["hôm qua cafe 35k, phở 50k bằng momo", [[35_000, "cafe", "Ví điện tử", -1], [50_000, "phở", "Ví điện tử", -1]]],
  ["cafe 1,5tr", [[1_500_000, "cafe", "Tiền mặt", 0]]],
  ["hôm qua ăn phở 50k", [[50_000, "ăn phở", "Tiền mặt", -1]]],
  ["chi 50k phở hôm qua", [[50_000, "phở", "Tiền mặt", -1]]],
  ["tối hôm kia ăn lẩu 300k", [[300_000, "ăn lẩu", "Tiền mặt", -2]]],
  ["mua áo 250k bằng thẻ", [[250_000, "áo", "Thẻ", 0]]],
  ["mua thẻ điện thoại 50k", [[50_000, "thẻ điện thoại", "Tiền mặt", 0]]],
  ["cafe 35k momo", [[35_000, "cafe", "Ví điện tử", 0]]],
  ["mua giày 900k bằng vts", [[900_000, "giày", "VTS MoMo (ghi nợ)", 0]]],
  ["đi chợ bằng xe máy 50k", [[50_000, "đi chợ bằng xe máy", "Tiền mặt", 0]]],
] as [string, [number, string, string, number][]][]) {
  test(`spend: ${msg}`, async () => {
    const { exp, moves, rows } = await say(msg);
    assert.deepEqual(exp.map((e) => [e.a, e.d, e.w, e.date]), want.map(([a, d, w, s]) => [a, d, w, localDate(s)]));
    assert.equal(moves.length, 0);
    assert.equal(rows("SELECT id FROM wallets").length, 5, "no wallet invented");
  });
}

for (const msg of ["bạn cho mượn 200k", "cho bạn mượn 200k"]) {
  test(`loan is left to the model: ${msg}`, async () => {
    const { calls, exp } = await say(msg);
    assert.equal(calls.length, 1);
    assert.equal(exp.length, 0);
  });
}

test("quên: … still forgets", async () => {
  const x = makeCtx();
  await tryManageMessage(x.c, "nhớ: anh thích cà phê");
  assert.equal(x.rows("SELECT id FROM memories").length, 1);
  await tryManageMessage(x.c, "quên: anh thích cà phê");
  assert.equal(x.rows("SELECT id FROM memories").length, 0);
});

test("a total after the items is not booked twice", async () => {
  const { exp } = await say("cafe 35k, phở 50k, tổng 85k");
  assert.deepEqual(exp.map((e) => e.a), [35_000, 50_000]);
});

test("several amounts that can't be split are asked about, not guessed", async () => {
  const { r, exp } = await say("mua áo 250k quần 300k");
  assert.equal(exp.length, 0);
  assert.ok(r?.missing);
});

// ---------- delete / edit ----------

async function ledger() {
  const x = makeCtx();
  await createExpenses(x.c, [
    { description: "cafe", amount: 35_000, wallet_id: 1 },
    { description: "cafe", amount: 40_000, wallet_id: 1 },
    { description: "phở", amount: 50_000, wallet_id: 1 },
  ]);
  return x;
}

test("xóa khoản cafe 35k: asks, then deletes that one only", async () => {
  const { c, rows } = await ledger();
  const r = await tryManageMessage(c, "xóa khoản cafe 35k");
  assert.equal(r?.needConfirm, true);
  assert.equal(rows(EXP).length, 3);
  await tryManageMessage(c, "có");
  assert.deepEqual(rows(EXP).map((e) => e.a), [40_000, 50_000]);
});

test("deleting an unknown expense writes nothing", async () => {
  const { c, rows } = await ledger();
  const r = await tryManageMessage(c, "xóa khoản trà sữa 35k");
  assert.equal(r?.outcomes[0].status, "need_info");
  assert.equal(rows(EXP).length, 3);
});

test("sửa khoản phở thành 60k", async () => {
  const { c, rows } = await ledger();
  await tryManageMessage(c, "sửa khoản phở thành 60k");
  assert.deepEqual(rows(EXP).map((e) => e.a), [35_000, 40_000, 60_000]);
});

// ---------- existing commands keep working ----------

test("transfer, topup, withdraw, debt", async () => {
  assert.deepEqual((await say("chuyển 100k từ tiền mặt sang momo")).moves.map((m) => [m.a, m.w]), [[-100_000, "Tiền mặt"], [100_000, "Ví điện tử"]]);
  assert.deepEqual((await say("thêm 500k vào tiền mặt")).moves.map((m) => [m.a, m.w]), [[500_000, "Tiền mặt"]]);
  assert.deepEqual((await say("rút 200k từ momo")).moves.map((m) => [m.a, m.w]), [[-200_000, "Ví điện tử"]]);
  const debt = await say("trả nợ vts 500k bằng tiền mặt");
  assert.deepEqual([debt.exp[0].w, debt.moves[0].w], ["Tiền mặt", "VTS MoMo (ghi nợ)"]);
  assert.match((await say("chuyển 100k")).r?.facts ?? "", /từ ví nào sang ví nào/);
});

test("a transfer can be dated", async () => {
  const { moves } = await say("Hôm qua chuyển 100k từ tiền mặt sang momo");
  assert.deepEqual(moves, [{ a: -100_000, w: "Tiền mặt", date: localDate(-1) }, { a: 100_000, w: "Ví điện tử", date: localDate(-1) }]);
});

test("capitalised messages work", async () => {
  assert.deepEqual((await say("Cafe 35k, Phở 50k")).exp.map((e) => e.a), [35_000, 50_000]);
  assert.equal((await say("Mẹ cho 1tr")).moves[0].a, 1_000_000);
  assert.equal((await say("Anh đang có 500k trong ví")).r, null);
});

test("tạo ví Techcombank creates it", async () => {
  const { rows } = await say("tạo ví Techcombank");
  assert.ok(rows("SELECT name FROM wallets").some((w) => w.name === "Techcombank"));
});

test("dates from the model are validated", async () => {
  assert.equal(resolveDate("hôm qua", "2026-03-01"), "2026-02-28");
  assert.equal(resolveDate("2026-02-31", "2026-03-01"), undefined);
  assert.equal(resolveDate("ngày 25/12", "2026-03-01"), "2025-12-25");
  assert.equal(resolveDate("linh tinh", "2026-03-01"), undefined);
  const { exp } = await say("ghi giúp anh khoản liên hoan công ty hồi tối hôm trước ở quán quen 50k",
    () => '{"actions":[{"type":"expense.create","amount":"50k","description":"liên hoan","date":"hôm qua"}]}');
  assert.deepEqual(exp.map((e) => [e.a, e.date]), [[50_000, localDate(-1)]]);
});
