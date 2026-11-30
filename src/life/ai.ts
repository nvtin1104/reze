import { aiCommandReply } from "../ai/chat";
import { modelFor } from "../ai/models";
import { searchExpenses } from "../ai/rag";
import { Ctx, getS } from "../config";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { createExpenses, findDuplicateExpenses, listExpenses, NewExpenseInput } from "./expenses";
import { getLifeSummary } from "./stats";
import { EXPENSE_CATEGORIES, fmtVnd, localNowParts, normalizeCategory, parseVnd } from "./types";
import { calcNetBalance, checkSpendBalances, formatWalletLine, listWalletBalances, reconcileWallet, recordTransfer, resolveWallet } from "./wallets";

const PENDING_TTL = 900; // 15 minutes

type ParsedExpenseItem = {
  description: string;
  amount: number;
  category?: string;
  wallet?: string;
  qty?: number;
  unit?: string;
  merchant?: string;
  date?: string;
  note?: string;
};

type ParsedTransfer = {
  kind: "transfer" | "income" | "withdraw";
  from_wallet?: string | null;
  to_wallet?: string | null;
  amount: number;
  date?: string;
  note?: string;
};

async function runJson<T>(c: Ctx, system: string, user: string, maxTokens = 400): Promise<T | null> {
  const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: maxTokens,
  } as any)) as { response?: unknown };
  const raw = typeof out.response === "string" ? out.response : JSON.stringify(out.response ?? "");
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}

async function savePending(c: Ctx, kind: "expense" | "transfer" | "reconcile", payload: unknown, reason: string): Promise<string> {
  const id = randomToken(10).replace(/[^A-Za-z0-9]/g, "x");
  const t = now();
  await c.env.DB.prepare("DELETE FROM pending_life_actions WHERE expires_ts < ?").bind(t).run();
  await c.env.DB.prepare(
    "INSERT INTO pending_life_actions(id,kind,payload,reason,created_ts,expires_ts) VALUES(?,?,?,?,?,?)",
  )
    .bind(id, kind, JSON.stringify(payload), reason, t, t + PENDING_TTL)
    .run();
  return id;
}

async function sayLife(c: Ctx, owner: string, fact: string, fallback: string, kb?: InlineKeyboard) {
  const text = await aiCommandReply(c, fact, fallback, { maxTokens: 300 });
  return sendTgText(c, owner, text, text === fallback ? "system" : "ai", kb);
}

/** Commit parsed expense items and build concise report with updated wallet balances. */
async function commitExpenses(
  c: Ctx,
  items: (ParsedExpenseItem & { wallet_id: number; wallet_name: string })[],
  source: string,
  fileId?: number | null,
): Promise<{ fact: string; fallback: string }> {
  const loc = localNowParts(c);
  const inputs: NewExpenseInput[] = items.map((it) => ({
    date: it.date && /^\d{4}-\d{2}-\d{2}$/.test(it.date) ? it.date : loc.date,
    category: normalizeCategory(it.category),
    description: it.description,
    qty: it.qty,
    unit: it.unit,
    amount: it.amount,
    wallet_id: it.wallet_id,
    merchant: it.merchant,
    source,
    file_id: fileId ?? null,
    note: it.note,
  }));

  const created = await createExpenses(c, inputs);
  const usedWalletIds = new Set(created.map((e) => e.wallet_id));
  const lines = created.map((e) => `${e.code} ${e.category} - ${e.description}: ${fmtVnd(e.amount)}`);
  const total = created.reduce((s, e) => s + e.amount, 0);
  const lowWarn = Number(getS(c, "life_low_balance_warning")) || 50000;
  const wallets = (await listWalletBalances(c)).filter((w) => usedWalletIds.has(w.id));
  const walletTxt = wallets.map((w) => formatWalletLine(w, lowWarn)).join(" | ");

  const fallback = `Đã ghi ${created.length} khoản (${fmtVnd(total)}):\n${lines.join("\n")}\nSố dư: ${walletTxt}`;
  const fact = `Vừa ghi xong ${created.length} khoản chi tiêu (tổng ${fmtVnd(total)}):\n${lines.join("\n")}\nSố dư hiện tại: ${walletTxt}\nHãy báo kết quả thật ngắn gọn, tự nhiên, nêu đúng mã CT, mô tả, số tiền và số dư ví.`;
  return { fact, fallback };
}

/** Handle /chi command or natural expense input. */
export async function handleExpenseInput(
  c: Ctx,
  owner: string,
  text: string,
  opts?: { fileId?: number | null; fromPhoto?: boolean },
): Promise<void> {
  const loc = localNowParts(c);
  if (!text.trim()) {
    const today = await listExpenses(c, { date: loc.date, limit: 20 });
    if (!today.length) {
      await sayLife(c, owner, "Người dùng xem chi tiêu hôm nay nhưng chưa có khoản nào.", "Hôm nay chưa có khoản chi nào. Dùng: /spend phở 45k, gửi xe 5k");
      return;
    }
    const sum = today.reduce((s, e) => s + e.amount, 0);
    const lines = today.map((e) => `${e.code} ${e.category} - ${e.description}: ${fmtVnd(e.amount)} (${e.wallet_name})`).join("\n");
    const fallback = `Chi tiêu hôm nay (${fmtVnd(sum)}):\n${lines}`;
    await sayLife(c, owner, `Chi tiêu hôm nay (tổng ${fmtVnd(sum)}):\n${lines}\nTrình bày gọn gàng, giữ đúng mã và số tiền.`, fallback);
    return;
  }

  const [wallets, pastHits] = await Promise.all([
    listWalletBalances(c),
    searchExpenses(c, text, null, { topK: 5, minScore: 0.35 }).catch(() => []),
  ]);
  const walletNames = wallets.map((w) => w.name).join(", ");
  const pastCtx = pastHits.length
    ? `\nCác khoản chi tương tự trước đây của người dùng (tham khảo danh mục, ví, hoặc giá quen dùng nếu người dùng nói "như cũ" / không nói rõ):\n` +
      pastHits.map((h) => `- ${h.text}`).join("\n")
    : "";
  const sys =
    `Hôm nay là ${loc.date} ${loc.time}. Trích xuất các khoản chi tiêu từ tin nhắn tiếng Việt thành JSON.\n` +
    `Danh mục hợp lệ: ${EXPENSE_CATEGORIES.join(", ")}.\n` +
    `Ví hợp lệ: ${walletNames}. Nếu câu mở đầu kiểu "momo: a, b" thì áp dụng ví đó cho cả câu; không nói thì tham khảo lịch sử tương tự hoặc để "".\n` +
    `Quy đổi tiền Việt: 45k=45000, 1tr2=1200000, 2 củ=2000000.${pastCtx}\n` +
    `Trả về JSON duy nhất: {"items":[{"description":"","amount":0,"category":"","wallet":"","qty":1,"unit":"lần","merchant":"","date":"${loc.date}","note":""}],"need_clarify":""}`;

  const parsed = await runJson<{ items?: ParsedExpenseItem[]; need_clarify?: string }>(c, sys, text.slice(0, 1500), 500);
  const rawItems = (parsed?.items ?? []).filter((it) => it.description && Number(it.amount) > 0);
  if (!rawItems.length) {
    const clarify = parsed?.need_clarify || "Mình chưa thấy rõ số tiền hoặc món cần ghi. Ví dụ: /spend momo: phở bò 45k, gửi xe 5k";
    await sayLife(c, owner, `Không trích được khoản chi từ "${text}". Hỏi lại ngắn gọn 1 câu để người dùng bổ sung số tiền hoặc món.`, clarify);
    return;
  }

  const resolved: (ParsedExpenseItem & { wallet_id: number; wallet_name: string })[] = [];
  const spendByWallet = new Map<number, number>();
  for (const it of rawItems) {
    const w = await resolveWallet(c, it.wallet || text.match(/^([^:]{2,20}):/)?.[1]);
    const amt = Math.round(Math.abs(Number(it.amount)));
    resolved.push({ ...it, amount: amt, wallet_id: w.id, wallet_name: w.name });
    spendByWallet.set(w.id, (spendByWallet.get(w.id) ?? 0) + amt);
  }

  const warnings = await checkSpendBalances(c, spendByWallet);
  const dups = await findDuplicateExpenses(
    c,
    resolved.map((r) => ({ date: r.date || loc.date, amount: r.amount, description: r.description, merchant: r.merchant })),
  );

  const previewLines = resolved
    .map((r) => `- ${r.description}: ${fmtVnd(r.amount)} (${normalizeCategory(r.category)}, ${r.wallet_name})`)
    .join("\n");

  if (warnings.length) {
    const pid = await savePending(c, "expense", { items: resolved, source: opts?.fromPhoto ? "photo" : "text", fileId: opts?.fileId ?? null }, "negative_balance");
    const wMsg = warnings
      .map((w) => `${w.wallet.name} hiện còn ${fmtVnd(w.wallet.current_balance)}, sắp chi ${fmtVnd(w.spending)} (thiếu ${fmtVnd(w.shortfall)})`)
      .join("; ");
    const fallback = `Chưa ghi vì ví không đủ số dư: ${wMsg}.\nCác khoản:\n${previewLines}\nBạn có thiếu khoản nạp/chuyển ví nào không, hay vẫn muốn ghi (chấp nhận số dư âm)?`;
    await sayLife(c, owner, `${fallback}\nHỏi lại thật gọn trong 1-2 câu.`, fallback, [[
      { text: "Vẫn ghi", callback_data: `lfe:force:${pid}` },
      { text: "Hủy", callback_data: `lfe:no:${pid}` },
    ]]);
    return;
  }

  if (opts?.fromPhoto || dups.length) {
    const reason = opts?.fromPhoto ? "photo_preview" : "duplicate";
    const pid = await savePending(c, "expense", { items: resolved, source: opts?.fromPhoto ? "photo" : "text", fileId: opts?.fileId ?? null }, reason);
    const note = dups.length ? `Có khoản tương tự đã ghi trước đó (${dups[0].code}: ${dups[0].description} ${fmtVnd(dups[0].amount)}). ` : "Mình đọc được từ ảnh:\n";
    const fallback = `${note}\n${previewLines}\nBấm Xác nhận để lưu vào sổ chi tiêu.`;
    await sayLife(c, owner, `${fallback}\nHiển thị gọn để người dùng xác nhận.`, fallback, [[
      { text: "Xác nhận", callback_data: `lfe:ok:${pid}` },
      { text: "Hủy", callback_data: `lfe:no:${pid}` },
    ]]);
    return;
  }

  const res = await commitExpenses(c, resolved, "text", opts?.fileId ?? null);
  await sayLife(c, owner, res.fact, res.fallback);
}

/** Handle /nap command (deposit, income, withdraw, transfer between wallets). */
export async function handleTransferInput(c: Ctx, owner: string, text: string): Promise<void> {
  if (!text.trim()) {
    await sayLife(c, owner, "Người dùng gõ /transfer nhưng chưa nhập nội dung. Nhắc ngắn gọn cách dùng: /transfer nạp momo 200k từ ck, hoặc /transfer nhận lương 8tr vào ck.", "Dùng: /transfer nạp momo 200k từ ck | /transfer nhận lương 8tr vào ck | /transfer rút 500k");
    return;
  }
  const loc = localNowParts(c);
  const wallets = await listWalletBalances(c);
  const sys =
    `Hôm nay là ${loc.date}. Phân tích lệnh nạp/rút/chuyển tiền giữa các ví thành JSON.\n` +
    `Danh sách ví: ${wallets.map((w) => w.name).join(", ")}.\n` +
    `Quy tắc: "nhận lương/được cho" -> kind="income", from_wallet=null, to_wallet=<ví nhận>; ` +
    `"rút 500k" -> kind="transfer", from_wallet="Chuyển khoản", to_wallet="Tiền mặt"; ` +
    `"nạp momo 200k từ vcb" -> kind="transfer", from_wallet="Chuyển khoản", to_wallet="Ví điện tử"; ` +
    `"trả nợ vts 500k từ ck" -> kind="transfer", from_wallet="Chuyển khoản", to_wallet="VTS MoMo (ghi nợ)".\n` +
    `Trả về JSON duy nhất: {"kind":"transfer","from_wallet":null,"to_wallet":null,"amount":0,"date":"${loc.date}","note":""}`;

  const parsed = await runJson<ParsedTransfer>(c, sys, text.slice(0, 600), 250);
  if (!parsed || !(Number(parsed.amount) > 0) || (!parsed.from_wallet && !parsed.to_wallet)) {
    await sayLife(c, owner, `Không rõ số tiền hoặc ví nguồn/đích trong "${text}". Hỏi lại ngắn gọn 1 câu.`, "Bạn muốn nạp/chuyển bao nhiêu tiền và giữa ví nào?");
    return;
  }

  const fromW = parsed.from_wallet ? await resolveWallet(c, parsed.from_wallet) : null;
  const toW = parsed.to_wallet ? await resolveWallet(c, parsed.to_wallet) : null;
  const amt = Math.round(Math.abs(Number(parsed.amount)));

  if (fromW && !fromW.is_debt && fromW.current_balance - amt < 0) {
    const pid = await savePending(
      c,
      "transfer",
      { from_wallet_id: fromW.id, to_wallet_id: toW?.id ?? null, amount: amt, date: parsed.date || loc.date, note: parsed.note || text },
      "negative_balance",
    );
    const fallback = `Ví ${fromW.name} hiện còn ${fmtVnd(fromW.current_balance)}, chuyển ${fmtVnd(amt)} sẽ bị âm ${fmtVnd(amt - fromW.current_balance)}. Bạn vẫn muốn ghi không?`;
    await sayLife(c, owner, fallback, fallback, [[
      { text: "Vẫn ghi", callback_data: `lfe:force:${pid}` },
      { text: "Hủy", callback_data: `lfe:no:${pid}` },
    ]]);
    return;
  }

  const { wallets: after } = await recordTransfer(c, {
    from_wallet_id: fromW?.id ?? null,
    to_wallet_id: toW?.id ?? null,
    amount: amt,
    date: parsed.date || loc.date,
    note: parsed.note || text,
  });
  const lowWarn = Number(getS(c, "life_low_balance_warning")) || 50000;
  const touched = after.filter((w) => w.id === fromW?.id || w.id === toW?.id);
  const wTxt = touched.map((w) => formatWalletLine(w, lowWarn)).join(" | ");
  const fallback = `Đã ghi giao dịch ví ${fmtVnd(amt)}.\nSố dư mới: ${wTxt}`;
  await sayLife(c, owner, `Đã ghi giao dịch ví ${fmtVnd(amt)} (${fromW ? `từ ${fromW.name}` : ""}${toW ? ` vào ${toW.name}` : ""}). Số dư mới: ${wTxt}. Báo ngắn gọn, tự nhiên.`, fallback);
}

/** Handle /vi command (check balances or reconcile actual balance like "/vi momo 120k"). */
export async function handleWalletInput(c: Ctx, owner: string, args: string): Promise<void> {
  const lowWarn = Number(getS(c, "life_low_balance_warning")) || 50000;
  const trimmed = args.trim();

  const mAmt = trimmed.match(/(\d+(?:[.,]\d+)?\s*(?:tr|triệu|trieu|củ|cu|k|nghìn|nghin|ngàn|ngan|cành|canh|đ|vnd)?(?:\s*\d{1,3})?)$/i);
  if (trimmed && mAmt) {
    const actual = parseVnd(mAmt[1]);
    const hint = trimmed.slice(0, mAmt.index).replace(/\b(còn|hiện|là|có)\b/gi, "").trim();
    if (actual !== null && hint) {
      const w = await resolveWallet(c, hint);
      const diff = actual - w.current_balance;
      if (diff === 0) {
        await sayLife(c, owner, `Số dư ví ${w.name} đang khớp đúng ${fmtVnd(actual)}.`, `${w.name} đang khớp đúng ${fmtVnd(actual)}.`);
        return;
      }
      const pid = await savePending(c, "reconcile", { wallet_id: w.id, wallet_name: w.name, actual }, "reconcile");
      const fallback = `${w.name}: sổ đang ghi ${fmtVnd(w.current_balance)}, thực tế ${fmtVnd(actual)} (lệch ${diff > 0 ? "+" : ""}${fmtVnd(diff)}). Bạn có muốn ghi dòng đối soát số dư để khớp không?`;
      await sayLife(c, owner, fallback, fallback, [[
        { text: "Đối soát ngay", callback_data: `lfe:ok:${pid}` },
        { text: "Hủy", callback_data: `lfe:no:${pid}` },
      ]]);
      return;
    }
  }

  const wallets = await listWalletBalances(c);
  const total = calcNetBalance(wallets);
  const lines = wallets.map((w) => `- ${formatWalletLine(w, lowWarn)}`).join("\n");
  const fallback = `Số dư các ví:\n${lines}\nTổng ròng: ${fmtVnd(total)}`;
  await sayLife(c, owner, `Người dùng xem số dư ví:\n${lines}\nTổng ròng: ${fmtVnd(total)}\nBáo ngắn gọn, tự nhiên, giữ đúng các con số.`, fallback);
}

/** Handle /thongke command (monthly spending summary). */
export async function handleStatsInput(c: Ctx, owner: string, args: string): Promise<void> {
  const low = args.trim().toLowerCase();
  const month = /^\d{4}-\d{2}$/.test(low) ? low : undefined;
  const s = await getLifeSummary(c, month);
  const topCats = s.categories.filter((x) => x.this_month > 0).sort((a, b) => b.this_month - a.this_month).slice(0, 6);
  const catLines = topCats.map((x) => `- ${x.category}: ${fmtVnd(x.this_month)} (${x.pct}%)`).join("\n") || "Chưa có giao dịch.";
  const walletLines = s.wallets.map((w) => formatWalletLine(w, s.low_balance_warning)).join(" | ");
  const budgetTxt = s.monthly_budget > 0 ? ` / ngân sách ${fmtVnd(s.monthly_budget)} (${Math.round((s.month_spent / s.monthly_budget) * 100)}%)` : "";

  const fallback =
    `Thống kê chi tiêu tháng ${s.month}:\n` +
    `- Tổng chi: ${fmtVnd(s.month_spent)} (${s.month_tx_count} giao dịch)${budgetTxt}\n` +
    `- Hôm nay: ${fmtVnd(s.today_spent)}\n` +
    `Danh mục nổi bật:\n${catLines}\n` +
    `Số dư ví: ${walletLines}`;

  await sayLife(c, owner, `${fallback}\nTóm tắt lại thật gọn gàng, tự nhiên, giữ chính xác mọi số liệu.`, fallback);
}

/** Handle Telegram inline buttons lfe:<ok|force|no>:<id>. */
export async function handleLifeCallback(
  c: Ctx,
  owner: string,
  act: string,
  id: string,
  msg?: { chat_id: number; message_id: number },
): Promise<string> {
  const row = await c.env.DB.prepare("SELECT * FROM pending_life_actions WHERE id=?")
    .bind(id)
    .first<{ id: string; kind: string; payload: string; expires_ts: number }>();

  const edit = (text: string) =>
    msg ? tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text }).catch(() => {}) : Promise.resolve();

  if (!row || row.expires_ts < now()) {
    await edit("Yêu cầu xác nhận đã hết hạn.");
    return "Đã hết hạn";
  }

  await c.env.DB.prepare("DELETE FROM pending_life_actions WHERE id=?").bind(id).run();
  if (act === "no") {
    await edit("Đã hủy thao tác.");
    return "Đã hủy";
  }

  const data = JSON.parse(row.payload);
  if (row.kind === "expense") {
    const res = await commitExpenses(c, data.items, data.source ?? "text", data.fileId ?? null);
    const reply = await aiCommandReply(c, res.fact, res.fallback, { maxTokens: 300 });
    await edit(reply);
    return "Đã lưu";
  }
  if (row.kind === "transfer") {
    const { wallets } = await recordTransfer(c, data);
    const lowWarn = Number(getS(c, "life_low_balance_warning")) || 50000;
    const touched = wallets.filter((w) => w.id === data.from_wallet_id || w.id === data.to_wallet_id);
    const fallback = `Đã ghi giao dịch ví ${fmtVnd(data.amount)}. Số dư: ${touched.map((w) => formatWalletLine(w, lowWarn)).join(" | ")}`;
    const reply = await aiCommandReply(c, `${fallback} Báo ngắn gọn, tự nhiên.`, fallback, { maxTokens: 220 });
    await edit(reply);
    return "Đã lưu";
  }
  if (row.kind === "reconcile") {
    const r = await reconcileWallet(c, data.wallet_id, data.actual);
    const fallback = `Đã đối soát ${r.wallet.name}: số dư mới ${fmtVnd(r.wallet.current_balance)} (điều chỉnh ${r.diff > 0 ? "+" : ""}${fmtVnd(r.diff)}).`;
    const reply = await aiCommandReply(c, `${fallback} Báo ngắn gọn, tự nhiên.`, fallback, { maxTokens: 220 });
    await edit(reply);
    return "Đã đối soát";
  }
  void owner;
  return "OK";
}

/** Fast regex gate (accent-tolerant, no ASCII-only \b on Vietnamese letters) so casual chat stays fast. */
const MONEY_RE = /\d+(?:[.,]\d+)?\s*(?:k|nghìn|nghin|ngàn|ngan|cành|canh|tr|triệu|trieu|củ|cu|đ|vnd)(?=$|[\s.,!?;:)])/i;
const LIFE_HINT_RE = /(chi tiêu|chi tieu|ghi chi|vừa mua|vua mua|đổ xăng|do xang|gửi xe|gui xe|đi chợ|di cho|tiền nhà|tien nha|tiền điện|tien dien|tiền nước|tien nuoc|momo|zalopay|vts|ví trả sau|vi tra sau|tiền mặt|tien mat|chuyển khoản|chuyen khoan|số dư|so du|còn bao nhiêu|con bao nhieu|bao nhiêu tiền|bao nhieu tien|nạp |nap |rút |rut |nhận lương|nhan luong|trả nợ|tra no|thống kê|thong ke|báo cáo tháng|ngân sách|ngan sach|như cũ|nhu cu|giống hôm trước|như mọi khi)/i;

/**
 * Optionally intercept natural-language finance/wallet messages in normal Telegram chat.
 * Returns true if handled, false to fall through to normal AI conversation.
 */
export async function tryHandleNaturalLife(
  c: Ctx,
  owner: string,
  text: string,
  opts?: { fileId?: number | null; fromPhoto?: boolean },
): Promise<boolean> {
  if (getS(c, "life_enabled") !== "1" || getS(c, "ai_enabled") !== "1") return false;
  const t = text.trim();
  if (!t || t.startsWith("/ooc")) return false;
  if (!MONEY_RE.test(t) && !LIFE_HINT_RE.test(t)) return false;

  const sys =
    `Phân loại ý định của tin nhắn tiếng Việt sau thành đúng 1 loại (chấp nhận viết tắt, thiếu dấu như "tien", "vi", "ck"):\n` +
    `- "expense": người dùng báo vừa chi tiền/mua đồ/ăn uống có số tiền (hoặc nói "như cũ" để ghi lại khoản quen)\n` +
    `- "transfer": nạp ví, rút tiền, chuyển tiền giữa các ví, nhận lương, trả nợ VTS\n` +
    `- "wallet": hỏi còn bao nhiêu tiền, hỏi số dư ví/tài khoản, hoặc báo số dư thực tế của ví\n` +
    `- "stats": hỏi thống kê chi tiêu tháng/hôm nay, ngân sách\n` +
    `- "chat": trò chuyện bình thường, không yêu cầu ghi hay tra sổ chi tiêu\n` +
    `Chỉ trả JSON: {"intent":"chat"}`;

  const cls = await runJson<{ intent?: string }>(c, sys, t.slice(0, 600), 40);
  const intent = cls?.intent ?? "chat";
  if (intent === "expense") { await handleExpenseInput(c, owner, t, opts); return true; }
  if (intent === "transfer") { await handleTransferInput(c, owner, t); return true; }
  if (intent === "wallet") { await handleWalletInput(c, owner, t); return true; }
  if (intent === "stats") { await handleStatsInput(c, owner, t); return true; }
  return false;
}
