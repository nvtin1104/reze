import assert from "node:assert/strict";
import { test } from "node:test";
import { createExpenses, deleteExpense, updateExpense } from "../src/life/expenses";
import { deleteTransfer, payDebt, recordTransfer } from "../src/life/wallets";
import { makeCtx } from "./helpers";

const CASH = 1, BANK = 2, VTS = 5;

function book() {
  const x = makeCtx();
  const bal = () => Object.fromEntries(x.rows("SELECT id, current_balance b FROM v_wallet_balances").map((w) => [w.id, w.b]));
  const live = (t: string) => x.rows(`SELECT * FROM ${t} WHERE deleted_ms IS NULL`);
  /** Every insert into a wallet's transfers fails for this wallet. */
  const breakWallet = (id: number) => x.db.exec(
    `CREATE TRIGGER boom BEFORE INSERT ON wallet_transfers WHEN NEW.wallet_id=${id} BEGIN SELECT RAISE(ABORT,'boom'); END`);
  return { ...x, bal, live, breakWallet };
}

async function owing() {
  const b = book();
  await createExpenses(b.c, [{ description: "mua trả sau", amount: 500_000, wallet_id: VTS }]);
  const paid = await payDebt(b.c, { from_wallet_id: CASH, to_wallet_id: VTS, amount: 500_000 });
  assert.deepEqual([b.bal()[CASH], b.bal()[VTS]], [-500_000, 0]);
  return { ...b, paid };
}

test("deleting a repayment from the expense side reopens the debt", async () => {
  const { c, paid, bal } = await owing();
  assert.equal(await deleteExpense(c, paid.expense.id), true);
  assert.deepEqual([bal()[CASH], bal()[VTS]], [0, -500_000]);
});

test("deleting a repayment from the transfer side refunds the cash", async () => {
  const { c, paid, bal } = await owing();
  assert.equal(await deleteTransfer(c, paid.transfers[0].id), true);
  assert.deepEqual([bal()[CASH], bal()[VTS]], [0, -500_000]);
});

test("editing a repayment moves both sides", async () => {
  const { c, paid, bal, live } = await owing();
  await updateExpense(c, paid.expense.id, { amount: 100_000, date: "2026-01-02", wallet_id: BANK });
  assert.deepEqual([bal()[CASH], bal()[BANK], bal()[VTS]], [0, -100_000, -400_000]);
  assert.equal(live("wallet_transfers")[0].date, "2026-01-02");
  await assert.rejects(updateExpense(c, paid.expense.id, { wallet_id: VTS }), /ví thường/);
});

test("repayments saved before the link existed are matched too", async () => {
  for (const side of ["expense", "transfer"]) {
    const { c, db, paid, bal } = await owing();
    db.exec("UPDATE wallet_transfers SET transfer_group=''");
    if (side === "expense") await deleteExpense(c, paid.expense.id); else await deleteTransfer(c, paid.transfers[0].id);
    assert.deepEqual([bal()[CASH], bal()[VTS]], [0, -500_000], side);
  }
});

test("only the matching repayment is touched", async () => {
  const { c, paid, bal } = await owing();
  await payDebt(c, { from_wallet_id: CASH, to_wallet_id: VTS, amount: 200_000 });
  await recordTransfer(c, { to_wallet_id: VTS, amount: 500_000 });
  await deleteExpense(c, paid.expense.id);
  assert.deepEqual([bal()[CASH], bal()[VTS]], [-200_000, 200_000]);
});

test("an ordinary expense or top-up is deleted alone", async () => {
  const b = book();
  const [e] = await createExpenses(b.c, [{ description: "phở", amount: 50_000, wallet_id: CASH }]);
  const { transfers } = await recordTransfer(b.c, { to_wallet_id: CASH, amount: 50_000 });
  await deleteTransfer(b.c, transfers[0].id);
  assert.equal(b.live("expenses").length, 1);
  await deleteExpense(b.c, e.id);
  assert.equal(b.bal()[CASH], 0);
});

test("a failed half leaves nothing behind", async () => {
  const b = book();
  b.breakWallet(VTS);
  await assert.rejects(payDebt(b.c, { from_wallet_id: CASH, to_wallet_id: VTS, amount: 1000 }));
  await assert.rejects(recordTransfer(b.c, { from_wallet_id: CASH, to_wallet_id: VTS, amount: 1000 }));
  assert.equal(b.live("expenses").length + b.live("wallet_transfers").length, 0);
});

test("a transfer needs two different wallets", async () => {
  await assert.rejects(recordTransfer(book().c, { from_wallet_id: CASH, to_wallet_id: CASH, amount: 1000 }), /khác nhau/);
});

test("a receipt is saved whole or not at all", async () => {
  const b = book();
  await assert.rejects(createExpenses(b.c, [
    { description: "a", amount: 1000, wallet_id: CASH }, { description: "b", amount: 1000, wallet_id: 999 },
  ]));
  assert.equal(b.live("expenses").length, 0);
  const got = await createExpenses(b.c, [
    { description: "a", amount: 1000, wallet_id: CASH }, { description: "b", amount: 2000, wallet_id: CASH },
  ]);
  assert.deepEqual(got.map((e) => [e.description, e.code.slice(-2)]), [["a", "01"], ["b", "02"]]);
  assert.ok(got[0].receipt_code && got[0].receipt_code === got[1].receipt_code);
});

test("expense codes: concurrent writes and more than 99 a day", async () => {
  const b = book();
  const one = (i: number) => createExpenses(b.c, [{ description: `x${i}`, amount: 1000, wallet_id: CASH }]);
  await Promise.all([1, 2, 3, 4, 5].map(one));
  for (let i = 6; i <= 120; i++) await one(i);
  assert.equal(new Set(b.live("expenses").map((e) => e.code)).size, 120);
  assert.match(b.live("expenses").at(-1).code, /-120$/);
});
