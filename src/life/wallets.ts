import { fuzzyMatchWalletHint, normalizeManageText, walletNameOverlap } from "../ai/typo";
import { Ctx, getS, setS } from "../config";
import { InputError, now, randomToken } from "../utils";
import { createExpenses, debtGroup, deleteExpense, restoreExpense, repaymentOf } from "./expenses";
import { ExpenseRow, fmtVnd, localNowParts, WalletBalance, WalletTransfer } from "./types";

export async function listWalletBalances(c: Ctx): Promise<WalletBalance[]> {
  const { results } = await c.env.DB.prepare("SELECT * FROM v_wallet_balances").all<WalletBalance>();
  return results;
}

export async function getWalletById(c: Ctx, id: number): Promise<WalletBalance | null> {
  return c.env.DB.prepare("SELECT * FROM v_wallet_balances WHERE id=?").bind(id).first<WalletBalance>();
}

export function calcNetBalance(wallets: WalletBalance[]): number {
  return wallets.filter((w) => !w.is_debt).reduce((sum, w) => sum + w.current_balance, 0);
}

export async function createWallet(
  c: Ctx,
  input: { name: string; is_debt?: boolean | number; initial_balance?: number; aliases?: string[] },
): Promise<WalletBalance> {
  const name = input.name.trim();
  if (!name) throw new Error("Tên ví không được để trống");

  const existing = await listWalletBalances(c);
  if (existing.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`Ví "${name}" đã tồn tại`);
  }

  const isDebt = input.is_debt ? 1 : 0;
  const initialBalance = Math.round(Number(input.initial_balance) || 0);
  const aliases = JSON.stringify(
    (input.aliases ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean),
  );
  const maxOrder = existing.reduce((m, w) => Math.max(m, w.sort_order), 0);

  const r = await c.env.DB.prepare(
    "INSERT INTO wallets(name, is_debt, initial_balance, aliases, sort_order) VALUES(?,?,?,?,?)",
  )
    .bind(name, isDebt, initialBalance, aliases, maxOrder + 1)
    .run();
  return (await getWalletById(c, r.meta.last_row_id as number))!;
}

export async function updateWallet(
  c: Ctx,
  id: number,
  input: { name?: string; is_debt?: boolean | number; initial_balance?: number; aliases?: string[] },
): Promise<WalletBalance | null> {
  const cur = await getWalletById(c, id);
  if (!cur) return null;

  const name = input.name !== undefined ? input.name.trim() : cur.name;
  if (!name) throw new Error("Tên ví không được để trống");

  if (input.name !== undefined) {
    const existing = await listWalletBalances(c);
    if (existing.some((w) => w.id !== id && w.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`Ví "${name}" đã tồn tại`);
    }
  }

  const isDebt = input.is_debt !== undefined ? (input.is_debt ? 1 : 0) : cur.is_debt;
  const initialBalance =
    input.initial_balance !== undefined ? Math.round(Number(input.initial_balance) || 0) : cur.initial_balance;
  const aliases =
    input.aliases !== undefined
      ? JSON.stringify(input.aliases.map((a) => a.trim().toLowerCase()).filter(Boolean))
      : cur.aliases;

  await c.env.DB.prepare("UPDATE wallets SET name=?, is_debt=?, initial_balance=?, aliases=? WHERE id=?")
    .bind(name, isDebt, initialBalance, aliases, id)
    .run();
  // The default wallet is stored by name: keep pointing at the same one.
  if (name !== cur.name && getS(c, "life_default_wallet").trim().toLowerCase() === cur.name.toLowerCase()) {
    await setS(c, "life_default_wallet", name);
  }
  return getWalletById(c, id);
}

export async function deleteWallet(c: Ctx, id: number): Promise<{ ok: boolean; error?: string }> {
  const cur = await getWalletById(c, id);
  if (!cur) return { ok: false, error: "Không tìm thấy ví" };

  const all = await listWalletBalances(c);
  if (all.length <= 1) return { ok: false, error: "Không thể xóa ví cuối cùng" };

  const [expCnt, trCnt] = await Promise.all([
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM expenses WHERE wallet_id=? AND deleted_ms IS NULL")
      .bind(id)
      .first<{ n: number }>(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM wallet_transfers WHERE wallet_id=? AND deleted_ms IS NULL")
      .bind(id)
      .first<{ n: number }>(),
  ]);
  if ((expCnt?.n ?? 0) > 0 || (trCnt?.n ?? 0) > 0) {
    return {
      ok: false,
      error: `Ví "${cur.name}" đang có ${expCnt?.n ?? 0} khoản chi và ${trCnt?.n ?? 0} giao dịch nạp/rút. Hãy xóa giao dịch trước khi xóa ví.`,
    };
  }

  const fixed = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM recurring_expenses WHERE wallet_id=?").bind(id).first<{ n: number }>().catch(() => null);
  if (fixed?.n) return { ok: false, error: `Ví "${cur.name}" đang dùng cho ${fixed.n} khoản chi cố định. Hãy xóa các khoản đó trước.` };

  // Remove soft-deleted rows referencing this wallet to satisfy foreign key constraints
  await c.env.DB.prepare("DELETE FROM expenses WHERE wallet_id=? AND deleted_ms IS NOT NULL").bind(id).run();
  await c.env.DB.prepare("DELETE FROM wallet_transfers WHERE wallet_id=? AND deleted_ms IS NOT NULL").bind(id).run();
  await c.env.DB.prepare("DELETE FROM wallets WHERE id=?").bind(id).run();
  return { ok: true };
}

export async function updateWalletInitialBalance(c: Ctx, id: number, initialBalance: number): Promise<WalletBalance | null> {
  const r = await c.env.DB.prepare("UPDATE wallets SET initial_balance=? WHERE id=?").bind(Math.round(initialBalance), id).run();
  if (!r.meta.changes) return null;
  return getWalletById(c, id);
}

const WALLET_NOISE = /^(?:mua|chi|tiêu|nạp|rút|chuyển|ăn|uống|cafe|nước|khác|tiền)$/i;

/** Turn a spoken wallet hint into a storable name, or null if it is not a name. */
export function tidyWalletName(raw: string): string | null {
  let s = normalizeManageText(raw).replace(/^ví\s+/i, "").replace(/^(?:vào|từ|sang|ở)\s+/i, "").trim();
  s = s.replace(/\s+/g, " ");
  if (!s || s.length < 2 || s.length > 40) return null;
  if (s.split(/\s+/).length > 4) return null;
  if (!/\p{L}/u.test(s) || WALLET_NOISE.test(s)) return null;
  if (/[A-ZĂÂÊÔƠƯĐ]/.test(s)) return s;
  return s.replace(/(^|\s)(\p{L})/gu, (_, sp: string, ch: string) => sp + ch.toUpperCase());
}

export function matchWallet(wallets: WalletBalance[], hint: string): WalletBalance | null {
  const cleaned = normalizeManageText(hint);
  const candidates = [cleaned, hint.trim()].filter(Boolean);
  for (const cand of candidates) {
    const low = cand.toLowerCase();
    const exact = wallets.find((w) => w.name.toLowerCase() === low);
    if (exact) return exact;

    const pairs: { alias: string; wallet: WalletBalance }[] = [];
    for (const w of wallets) {
      pairs.push({ alias: w.name.toLowerCase(), wallet: w });
      try {
        const arr = JSON.parse(w.aliases || "[]") as string[];
        for (const a of arr) if (a.trim()) pairs.push({ alias: a.trim().toLowerCase(), wallet: w });
      } catch { /* ignore bad aliases json */ }
    }
    pairs.sort((a, b) => b.alias.length - a.alias.length);
    const named = pairs.find((p) => p.alias === low);
    if (named) return named.wallet;
    for (const p of pairs) {
      if (walletNameOverlap(low, p.alias)) return p.wallet;
    }

    const fuzzy = fuzzyMatchWalletHint(cand, wallets);
    if (fuzzy) {
      const w = wallets.find((x) => x.id === fuzzy.id);
      if (w) return w;
    }
  }
  if (/^(mặt|tiền\s*mặt|tm|cash)$/i.test(cleaned)) {
    return wallets.find((w) => /tiền\s*mặt/i.test(w.name)) ?? null;
  }
  return null;
}

export class UnknownWalletError extends InputError {
  constructor(name: string, wallets: WalletBalance[]) {
    super(`Em không thấy ví "${name}". Đang có: ${wallets.map((w) => w.name).join(", ")}.`);
  }
}

export type ResolvedWallet = WalletBalance & { created?: boolean };

/**
 * Resolve a wallet name or alias (longest alias first, e.g. "vts momo" before "momo").
 * With `create`, an explicit unknown name becomes a new wallet at 0đ.
 * With `strict`, an unknown name is an error instead of the default wallet.
 * Otherwise falls back to `life_default_wallet` ("Tiền mặt").
 */
export async function resolveWallet(
  c: Ctx,
  hint?: string | null,
  opts?: { create?: boolean; strict?: boolean },
): Promise<ResolvedWallet> {
  const wallets = await listWalletBalances(c);
  if (hint && hint.trim()) {
    const found = wallets.length ? matchWallet(wallets, hint) : null;
    if (found) return found;
    if (opts?.create) {
      const name = tidyWalletName(hint);
      if (!name) throw new Error(`Em chưa nhận ra tên ví "${hint.trim()}".`);
      const created = await createWallet(c, { name, initial_balance: 0 });
      return { ...created, created: true };
    }
    if (opts?.strict) throw new UnknownWalletError(hint.trim(), wallets);
  }

  if (!wallets.length) throw new Error("Chưa có ví nào trong CSDL (cần chạy migration 0002_life.sql)");
  const defName = getS(c, "life_default_wallet").trim().toLowerCase() || "tiền mặt";
  return wallets.find((w) => w.name.toLowerCase() === defName) ?? wallets[0];
}

export type BalanceWarning = {
  wallet: WalletBalance;
  spending: number;
  after: number;
  shortfall: number;
};

/**
 * Check whether spending `spendByWalletId` would make any non-debt wallet go negative.
 * Debt wallets (`is_debt === 1`) are never blocked.
 */
export async function checkSpendBalances(c: Ctx, spendByWalletId: Map<number, number>): Promise<BalanceWarning[]> {
  const wallets = await listWalletBalances(c);
  const byId = new Map(wallets.map((w) => [w.id, w]));
  const warnings: BalanceWarning[] = [];
  for (const [wid, spending] of spendByWalletId.entries()) {
    const w = byId.get(wid);
    if (!w || w.is_debt) continue;
    const after = w.current_balance - spending;
    if (after < 0) {
      warnings.push({ wallet: w, spending, after, shortfall: Math.abs(after) });
    }
  }
  return warnings;
}

const transferInsert = (c: Ctx, date: string, walletId: number, amount: number, group: string, note: string, ts: number) =>
  c.env.DB.prepare("INSERT INTO wallet_transfers(date,wallet_id,amount,transfer_group,note,ts) VALUES(?,?,?,?,?,?)")
    .bind(date, walletId, amount, group, note, ts);

/** Record a single deposit/income/adjustment, or a paired transfer between two wallets. */
export async function recordTransfer(
  c: Ctx,
  input: {
    date?: string;
    from_wallet_id?: number | null;
    to_wallet_id?: number | null;
    amount: number;
    note?: string;
  },
): Promise<{ transfers: WalletTransfer[]; wallets: WalletBalance[] }> {
  const amt = Math.round(Math.abs(input.amount));
  if (!amt) throw new InputError("Số tiền phải lớn hơn 0");
  const date = input.date || localNowParts(c).date;
  const ts = now();
  const note = (input.note ?? "").trim();
  const group = input.from_wallet_id && input.to_wallet_id ? `tr_${randomToken(8)}` : "";
  if (group && input.from_wallet_id === input.to_wallet_id) throw new Error("Ví nguồn và ví đích phải khác nhau");

  // Both halves in one transaction: money never leaves one wallet without reaching the other.
  const stmts: D1PreparedStatement[] = [];
  if (input.from_wallet_id) stmts.push(transferInsert(c, date, input.from_wallet_id, -amt, group, note, ts));
  if (input.to_wallet_id) stmts.push(transferInsert(c, date, input.to_wallet_id, amt, group, note, ts));
  if (!stmts.length) throw new InputError("Cần ít nhất một ví nguồn hoặc ví đích");
  const createdIds = (await c.env.DB.batch([...stmts, ...(c.mark?.() ?? [])])).slice(0, stmts.length).map((r) => r.meta.last_row_id as number);

  const { results } = await c.env.DB.prepare(
    `SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id = t.wallet_id
     WHERE t.id IN (${createdIds.map(() => "?").join(",")})`,
  )
    .bind(...createdIds)
    .all<WalletTransfer>();

  return { transfers: results, wallets: await listWalletBalances(c) };
}

/** Record a reconciliation adjustment ("đối soát số dư") so wallet balance matches actualAmount. */
export async function reconcileWallet(c: Ctx, walletId: number, actualAmount: number, date?: string): Promise<{ diff: number; wallet: WalletBalance }> {
  if (!Number.isFinite(actualAmount)) throw new InputError("Số dư không hợp lệ");
  const w = await getWalletById(c, walletId);
  if (!w) throw new InputError("Không tìm thấy ví");
  const diff = Math.round(actualAmount) - w.current_balance;
  if (diff !== 0) {
    await c.env.DB.prepare(
      "INSERT INTO wallet_transfers(date,wallet_id,amount,transfer_group,note,ts) VALUES(?,?,?,?,?,?)",
    )
      .bind(date || localNowParts(c).date, walletId, diff, "", "đối soát số dư", now())
      .run();
  }
  const updated = (await getWalletById(c, walletId))!;
  return { diff, wallet: updated };
}

export async function listTransfers(c: Ctx, limit = 50, month?: string): Promise<WalletTransfer[]> {
  if (month) {
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id = t.wallet_id
       WHERE t.deleted_ms IS NULL AND substr(t.date, 1, 7) = ? ORDER BY t.date DESC, t.id DESC LIMIT ?`,
    )
      .bind(month, limit)
      .all<WalletTransfer>();
    return results;
  }
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id = t.wallet_id
     WHERE t.deleted_ms IS NULL ORDER BY t.date DESC, t.id DESC LIMIT ?`,
  )
    .bind(limit)
    .all<WalletTransfer>();
  return results;
}

export async function deleteTransfer(c: Ctx, id: number): Promise<boolean> {
  const row = await c.env.DB.prepare("SELECT id, transfer_group FROM wallet_transfers WHERE id=? AND deleted_ms IS NULL")
    .bind(id)
    .first<{ id: number; transfer_group: string }>();
  if (!row) return false;
  // The debt side of a repayment: undo the whole repayment, cash side included.
  const repayment = await repaymentOf(c, id);
  if (repayment) return deleteExpense(c, repayment);
  const ts = Date.now();
  if (row.transfer_group) {
    await c.env.DB.prepare("UPDATE wallet_transfers SET deleted_ms=? WHERE transfer_group=?").bind(ts, row.transfer_group).run();
  } else {
    await c.env.DB.prepare("UPDATE wallet_transfers SET deleted_ms=? WHERE id=?").bind(ts, id).run();
  }
  return true;
}

/** Undo deleteTransfer, with everything that was deleted along with it. */
export async function restoreTransfer(c: Ctx, id: number): Promise<boolean> {
  const row = await c.env.DB.prepare("SELECT transfer_group, amount, deleted_ms FROM wallet_transfers WHERE id=? AND deleted_ms IS NOT NULL")
    .bind(id).first<{ transfer_group: string; amount: number; deleted_ms: number }>();
  if (!row) return false;
  const paid = await c.env.DB.prepare("SELECT id FROM expenses WHERE source='pay_debt' AND deleted_ms=? AND amount=?")
    .bind(row.deleted_ms, row.amount).first<{ id: number }>();
  if (paid) return restoreExpense(c, paid.id);
  await c.env.DB.prepare("UPDATE wallet_transfers SET deleted_ms=NULL WHERE id=? OR (transfer_group<>'' AND transfer_group=? AND deleted_ms=?)")
    .bind(id, row.transfer_group, row.deleted_ms).run();
  return true;
}

/**
 * Pay down a BNPL / credit (is_debt) wallet from a cash wallet.
 * Records an expense on the source wallet (source=pay_debt) and a one-sided
 * credit transfer into the debt wallet, saved together and linked (debtGroup), so editing or
 * deleting either one keeps both wallets correct.
 */
export async function payDebt(
  c: Ctx,
  input: {
    from_wallet_id: number;
    to_wallet_id: number;
    amount: number;
    date?: string;
    note?: string;
  },
): Promise<{ expense: ExpenseRow; transfers: WalletTransfer[]; wallets: WalletBalance[] }> {
  const amt = Math.round(Math.abs(input.amount));
  if (!amt) throw new InputError("Số tiền phải lớn hơn 0");
  if (input.from_wallet_id === input.to_wallet_id) throw new Error("Ví nguồn và ví nợ phải khác nhau");

  const fromW = await getWalletById(c, input.from_wallet_id);
  if (!fromW) throw new Error("Không tìm thấy ví nguồn");
  if (fromW.is_debt) throw new Error("Ví nguồn phải là ví thường (không phải trả sau)");

  const toW = await getWalletById(c, input.to_wallet_id);
  if (!toW) throw new Error("Không tìm thấy ví nợ");
  if (!toW.is_debt) throw new Error("Ví đích phải là ví trả sau / ghi nợ");

  const date = input.date || localNowParts(c).date;
  const note = (input.note ?? "").trim() || `Trả nợ ${toW.name}`;

  const [expense] = await createExpenses(c, [{
    date,
    category: "Trả nợ",
    description: `Trả nợ ${toW.name}`,
    amount: amt,
    wallet_id: fromW.id,
    merchant: toW.name,
    source: "pay_debt",
    note,
  }], ([code]) => [transferInsert(c, date, toW.id, amt, debtGroup(code), note, now())]);
  if (!expense) throw new Error("Không tạo được khoản chi trả nợ");

  const { results: transfers } = await c.env.DB.prepare(
    `SELECT t.*, w.name AS wallet_name FROM wallet_transfers t JOIN wallets w ON w.id = t.wallet_id
     WHERE t.transfer_group = ? AND t.deleted_ms IS NULL`,
  ).bind(debtGroup(expense.code)).all<WalletTransfer>();
  const wallets = await listWalletBalances(c);

  return { expense, transfers, wallets };
}

/** Format concise wallet summary lines (no icon text). */
export function formatWalletLine(w: WalletBalance, lowWarn: number): string {
  if (w.is_debt) {
    if (w.current_balance < 0) return `${w.name}: ${fmtVnd(w.current_balance)} (nợ trả sau)`;
    return `${w.name}: ${fmtVnd(w.current_balance)}`;
  }
  const flag = w.current_balance < 0 ? " (âm)" : w.current_balance < lowWarn ? " (sắp hết)" : "";
  return `${w.name}: ${fmtVnd(w.current_balance)}${flag}`;
}
