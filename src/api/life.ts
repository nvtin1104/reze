import { Ctx, setS } from "../config";
import { createExpenses, deleteExpense, listCategoryNames, listExpenses, updateExpense } from "../life/expenses";
import { exportLifeCsv, getLifeSummary } from "../life/stats";
import {
  createWallet,
  deleteTransfer,
  deleteWallet,
  listTransfers,
  listWalletBalances,
  payDebt,
  reconcileWallet,
  recordTransfer,
  resolveWallet,
  updateWallet,
} from "../life/wallets";
import { json } from "../utils";

export async function lifeApi(req: Request, c: Ctx, url: URL): Promise<Response> {
  const p = url.pathname;
  const method = req.method;

  // Single batched endpoint for the dedicated Finance Workspace (1 HTTP call instead of 3)
  if (p === "/api/life/dashboard" && method === "GET") {
    const month = url.searchParams.get("month") ?? undefined;
    const [summary, expenses, transfers, categories] = await Promise.all([
      getLifeSummary(c, month),
      listExpenses(c, { month, limit: 300 }),
      listTransfers(c, 100, month),
      listCategoryNames(c),
    ]);
    return json({ summary, expenses, transfers, meta: { categories } });
  }

  if (p === "/api/life/summary" && method === "GET") {
    const month = url.searchParams.get("month") ?? undefined;
    const [summary, categories] = await Promise.all([getLifeSummary(c, month), listCategoryNames(c)]);
    return json({ ...summary, meta: { categories } });
  }

  if (p === "/api/life/budget" && method === "PUT") {
    const b = (await req.json()) as { monthly_budget?: number };
    const val = Math.max(0, Math.round(Number(b.monthly_budget) || 0));
    await setS(c, "life_monthly_budget", String(val));
    return json({ ok: true, monthly_budget: val });
  }

  if (p === "/api/life/wallets" && method === "GET") {
    return json({ wallets: await listWalletBalances(c) });
  }
  if (p === "/api/life/wallets" && method === "POST") {
    const b = (await req.json()) as { name?: string; is_debt?: boolean | number; initial_balance?: number; aliases?: string[] };
    try {
      const wallet = await createWallet(c, {
        name: b.name ?? "",
        is_debt: b.is_debt,
        initial_balance: b.initial_balance,
        aliases: b.aliases,
      });
      return json({ ok: true, wallet });
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }
  const wm = p.match(/^\/api\/life\/wallets\/(\d+)$/);
  if (wm && method === "PUT") {
    const b = (await req.json()) as {
      name?: string;
      is_debt?: boolean | number;
      initial_balance?: number;
      actual_balance?: number;
      aliases?: string[];
    };
    const id = Number(wm[1]);
    if (b.actual_balance !== undefined) {
      return json({ ok: true, ...(await reconcileWallet(c, id, Number(b.actual_balance))) });
    }
    if (b.name !== undefined || b.is_debt !== undefined || b.initial_balance !== undefined || b.aliases !== undefined) {
      try {
        const w = await updateWallet(c, id, b);
        return w ? json({ ok: true, wallet: w }) : json({ error: "Không tìm thấy ví" }, 404);
      } catch (e) {
        return json({ error: (e as Error).message }, 400);
      }
    }
    return json({ error: "Thiếu thông tin cập nhật ví" }, 400);
  }
  if (wm && method === "DELETE") {
    const res = await deleteWallet(c, Number(wm[1]));
    return res.ok ? json({ ok: true }) : json({ error: res.error || "Không thể xóa ví" }, 400);
  }

  if (p === "/api/life/transfers" && method === "GET") {
    const month = url.searchParams.get("month") ?? undefined;
    const limit = Number(url.searchParams.get("limit")) || 50;
    return json({ transfers: await listTransfers(c, limit, month) });
  }
  if (p === "/api/life/transfers" && method === "POST") {
    const b = (await req.json()) as { date?: string; from_wallet_id?: number | null; to_wallet_id?: number | null; amount?: number; note?: string };
    if (!(Number(b.amount) > 0)) return json({ error: "Số tiền không hợp lệ" }, 400);
    const r = await recordTransfer(c, {
      date: b.date,
      from_wallet_id: b.from_wallet_id ?? null,
      to_wallet_id: b.to_wallet_id ?? null,
      amount: Number(b.amount),
      note: b.note,
    });
    return json({ ok: true, ...r });
  }
  if (p === "/api/life/pay-debt" && method === "POST") {
    const b = (await req.json()) as {
      from_wallet_id?: number;
      to_wallet_id?: number;
      amount?: number;
      date?: string;
      note?: string;
    };
    if (!(Number(b.amount) > 0)) return json({ error: "Số tiền không hợp lệ" }, 400);
    if (!b.from_wallet_id || !b.to_wallet_id) return json({ error: "Cần ví nguồn và ví trả sau" }, 400);
    try {
      const r = await payDebt(c, {
        from_wallet_id: Number(b.from_wallet_id),
        to_wallet_id: Number(b.to_wallet_id),
        amount: Number(b.amount),
        date: b.date,
        note: b.note,
      });
      return json({ ok: true, ...r });
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }
  const tm = p.match(/^\/api\/life\/transfers\/(\d+)$/);
  if (tm && method === "DELETE") {
    return json({ ok: await deleteTransfer(c, Number(tm[1])) });
  }

  if (p === "/api/life/expenses" && method === "GET") {
    const month = url.searchParams.get("month") ?? undefined;
    const date = url.searchParams.get("date") ?? undefined;
    const category = url.searchParams.get("category") ?? undefined;
    const limit = Number(url.searchParams.get("limit")) || 100;
    return json({ expenses: await listExpenses(c, { month, date, category, limit }) });
  }
  if (p === "/api/life/expenses" && method === "POST") {
    const b = (await req.json()) as {
      date?: string; time?: string; category?: string; description?: string;
      qty?: number; unit?: string; amount?: number; wallet_id?: number; wallet?: string;
      merchant?: string; note?: string;
    };
    if (!(b.description ?? "").trim() || !(Number(b.amount) > 0)) return json({ error: "Thiếu mô tả hoặc số tiền" }, 400);
    const walletId = b.wallet_id ? Number(b.wallet_id) : (await resolveWallet(c, b.wallet)).id;
    const [created] = await createExpenses(c, [{
      date: b.date,
      time: b.time,
      category: b.category,
      description: b.description!,
      qty: b.qty,
      unit: b.unit,
      amount: Number(b.amount),
      wallet_id: walletId,
      merchant: b.merchant,
      source: "web",
      note: b.note,
    }]);
    return json({ ok: true, expense: created });
  }
  const em = p.match(/^\/api\/life\/expenses\/(\d+)$/);
  if (em) {
    const id = Number(em[1]);
    if (method === "PUT") {
      const b = (await req.json()) as Parameters<typeof updateExpense>[2];
      const updated = await updateExpense(c, id, b);
      return updated ? json({ ok: true, expense: updated }) : json({ error: "not found" }, 404);
    }
    if (method === "DELETE") {
      return json({ ok: await deleteExpense(c, id) });
    }
  }

  if (p === "/api/life/export" && method === "GET") {
    const table = url.searchParams.get("table") === "transfers" ? "transfers" : "expenses";
    const month = url.searchParams.get("month") ?? undefined;
    const { filename, csv } = await exportLifeCsv(c, table, month);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  return json({ error: "not found" }, 404);
}
