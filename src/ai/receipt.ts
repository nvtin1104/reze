import { Ctx, delS, getS, setS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, fmtVnd, parseVnd } from "../life/types";
import { listWalletBalances, resolveWallet } from "../life/wallets";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { aiCommandReply } from "./chat";
import { modelFor } from "./models";
import { describeImage } from "./vision";

const PENDING_PREFIX = "pending_receipt:";
const PENDING_TTL_SEC = 600;

export type ParsedReceipt = {
  kind: "expense" | "transfer" | "topup" | "unknown";
  amount: number | null;
  description: string;
  category: string;
  wallet: string;
  merchant: string;
  note: string;
  raw: string;
};

type PendingReceipt = ParsedReceipt & {
  exp: number;
  file_id: number | null;
};

/** Vision + JSON extract for MoMo / bank / e-wallet payment screenshots. */
export async function parseReceiptImage(c: Ctx, bytes: ArrayBuffer): Promise<ParsedReceipt> {
  const wallets = await listWalletBalances(c).catch(() => []);
  const walletNames = wallets.map((w) => `${w.name}${w.is_debt ? " (nợ)" : ""}`).join(", ") || "Tiền mặt, MoMo, Chuyển khoản";
  const cats = EXPENSE_CATEGORIES.join(", ");

  const prompt =
    "Đây là ảnh màn hình giao dịch / biên lai thanh toán (MoMo, ngân hàng, ví điện tử, hóa đơn…). "
    + "Đọc chữ trên ảnh và trích giao dịch. Chỉ trả JSON hợp lệ, không markdown:\n"
    + '{"kind":"expense"|"transfer"|"topup"|"unknown","amount":number|null,'
    + '"description":"...","category":"...","wallet":"...","merchant":"...","note":"...","ocr":"tóm tắt ngắn"}\n'
    + `- kind=expense nếu thanh toán/chi tiêu; topup nếu nạp tiền vào ví; transfer nếu chuyển giữa hai ví; unknown nếu không phải giao dịch.\n`
    + `- amount là số VND nguyên (300000), không dấu chấm.\n`
    + `- category một trong: ${cats}\n`
    + `- wallet gần đúng một trong: ${walletNames} (vd MoMo → Ví điện tử / momo; tiền mặt → Tiền mặt)\n`
    + `- description ngắn (vd "Tiền điện PE14000"); merchant là dịch vụ/người nhận nếu có.\n`
    + "Nếu không đọc được số tiền thì amount=null.";

  const raw = await describeImage(c, bytes, prompt);
  return normalizeParsed(raw);
}

function normalizeParsed(raw: string): ParsedReceipt {
  const fallback: ParsedReceipt = {
    kind: "unknown",
    amount: null,
    description: "",
    category: "Khác",
    wallet: "",
    merchant: "",
    note: "",
    raw: raw.slice(0, 800),
  };
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return fallback;
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const kindRaw = String(j.kind ?? "unknown").toLowerCase();
    const kind: ParsedReceipt["kind"] =
      kindRaw === "expense" || kindRaw === "transfer" || kindRaw === "topup" ? kindRaw : "unknown";
    let amount: number | null = null;
    if (typeof j.amount === "number" && Number.isFinite(j.amount) && j.amount > 0) amount = Math.round(j.amount);
    else if (typeof j.amount === "string") amount = parseVnd(j.amount) ?? (Number(String(j.amount).replace(/[.,\s]/g, "")) || null);

    const cat = String(j.category ?? "Khác").trim();
    const category = EXPENSE_CATEGORIES.find((x) => x.toLowerCase() === cat.toLowerCase()) ?? guessBillCategory(String(j.description ?? ""), String(j.merchant ?? ""));

    return {
      kind: amount && kind === "unknown" ? "expense" : kind,
      amount,
      description: String(j.description ?? j.ocr ?? "").trim().slice(0, 200),
      category,
      wallet: String(j.wallet ?? "").trim().slice(0, 80),
      merchant: String(j.merchant ?? "").trim().slice(0, 120),
      note: String(j.note ?? j.ocr ?? "").trim().slice(0, 300),
      raw: raw.slice(0, 800),
    };
  } catch {
    return fallback;
  }
}

function guessBillCategory(desc: string, merchant: string): string {
  const d = `${desc} ${merchant}`.toLowerCase();
  if (/điện|evn|điện\s*lực|power/.test(d)) return "Hóa đơn";
  if (/nước|cước|internet|wifi|viettel|vnpt|fpt/.test(d)) return "Hóa đơn";
  if (/grab|be\b|xăng|taxi/.test(d)) return "Di chuyển";
  if (/shopee|lazada|tiki|mua/.test(d)) return "Mua sắm";
  if (/phở|cơm|cafe|ăn/.test(d)) return "Ăn uống";
  return "Khác";
}

async function savePending(c: Ctx, id: string, data: PendingReceipt) {
  await setS(c, PENDING_PREFIX + id, JSON.stringify(data));
}

async function loadPending(c: Ctx, id: string): Promise<PendingReceipt | null> {
  const raw = (c.s[PENDING_PREFIX + id] ?? "").trim();
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingReceipt;
    if (!p || p.exp < now()) {
      await delS(c, PENDING_PREFIX + id);
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

async function clearPending(c: Ctx, id: string) {
  await delS(c, PENDING_PREFIX + id);
}

function summaryLines(p: ParsedReceipt): string {
  const lines = [
    p.kind === "topup" ? "Có vẻ là giao dịch nạp tiền:" : p.kind === "transfer" ? "Có vẻ là chuyển khoản:" : "Em đọc được giao dịch:",
    p.amount ? `• Số tiền: ${fmtVnd(p.amount)}` : "• Số tiền: (chưa đọc được)",
    p.description ? `• Mô tả: ${p.description}` : "",
    p.merchant ? `• Đơn vị: ${p.merchant}` : "",
    p.category ? `• Danh mục: ${p.category}` : "",
    p.wallet ? `• Ví: ${p.wallet}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

/**
 * Analyze a payment screenshot and offer inline choices to record it.
 * Returns true if handled (caller should not fall through to "đã lưu tệp").
 */
export async function handleReceiptImage(
  c: Ctx,
  owner: string,
  bytes: ArrayBuffer,
  fileId: number | null,
): Promise<boolean> {
  if (getS(c, "life_enabled") !== "1" || getS(c, "ai_enabled") !== "1") return false;

  let parsed: ParsedReceipt;
  try {
    parsed = await parseReceiptImage(c, bytes);
  } catch (e) {
    console.error("parseReceiptImage", e);
    return false;
  }

  // Not a clear money screenshot → let caller use generic file/vision flow
  if (!parsed.amount || parsed.amount <= 0 || parsed.kind === "unknown") return false;

  const id = randomToken(8);
  await savePending(c, id, { ...parsed, exp: now() + PENDING_TTL_SEC, file_id: fileId });

  const fact = summaryLines(parsed) + "\nAnh muốn em ghi vào sổ chi tiêu không?";
  const reply = await aiCommandReply(
    c,
    "Anh vừa gửi ảnh biên lai/giao dịch. Em đã đọc được các số liệu sau (bám sát, không bịa thêm):\n"
      + summaryLines(parsed)
      + "\nHãy hỏi ngắn gọn anh có muốn ghi sổ không; nhắc có nút bên dưới.",
    fact,
  );

  const kb: InlineKeyboard = [
    [
      { text: "Ghi chi tiêu", callback_data: `rx:y:${id}` },
      { text: "Bỏ qua", callback_data: `rx:n:${id}` },
    ],
  ];
  // Optional second row if looks like bill
  if (/hóa đơn|điện|nước/i.test(parsed.category + parsed.description + parsed.merchant)) {
    kb.push([{ text: "Ghi (Hóa đơn)", callback_data: `rx:b:${id}` }]);
  }

  await sendTgText(c, owner, reply, "ai", kb);
  return true;
}

/** Inline buttons `rx:<y|n|b>:<id>`. Returns toast text. */
export async function handleReceiptCallback(
  c: Ctx,
  act: string,
  id: string,
  msg?: { chat_id: number; message_id: number },
): Promise<string> {
  const pending = await loadPending(c, id);
  if (!pending) {
    if (msg) {
      await tg(c, "editMessageText", undefined, {
        chat_id: msg.chat_id,
        message_id: msg.message_id,
        text: "Giao dịch này đã hết hạn hoặc đã xử lý.",
      }).catch(() => {});
    }
    return "Hết hạn";
  }

  if (act === "n") {
    await clearPending(c, id);
    const line = "Đã bỏ qua, không ghi sổ.";
    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line }).catch(() => {});
    return "Đã bỏ qua";
  }

  if (act !== "y" && act !== "b") return "Không hợp lệ";

  try {
    const category = act === "b" ? "Hóa đơn" : pending.category;
    const w = await resolveWallet(c, pending.wallet || "momo");
    const desc = pending.description || pending.merchant || "Chi tiêu từ ảnh";
    const [created] = await createExpenses(c, [{
      amount: pending.amount!,
      description: desc,
      category,
      wallet_id: w.id,
      merchant: pending.merchant,
      note: pending.note,
      source: "telegram_receipt",
      file_id: pending.file_id,
    }]);
    await clearPending(c, id);

    const bal = (await listWalletBalances(c)).find((x) => x.id === w.id);
    const line =
      `Đã ghi ${created?.code ?? "chi tiêu"}: ${desc} ${fmtVnd(pending.amount!)} `
      + `(${category}) từ ví ${w.name}.`
      + (bal ? ` Số dư ${w.name}: ${fmtVnd(bal.current_balance)}.` : "");

    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line }).catch(() => {});
    return "Đã ghi sổ";
  } catch (e) {
    console.error("receipt confirm", e);
    return (e as Error).message || "Lỗi ghi sổ";
  }
}
