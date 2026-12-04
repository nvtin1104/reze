import { Ctx, delS, getS, setS } from "../config";
import { createExpenses } from "../life/expenses";
import { EXPENSE_CATEGORIES, fmtVnd, parseVnd } from "../life/types";
import { listWalletBalances, resolveWallet } from "../life/wallets";
import { createNote, noteTitle } from "../notes";
import { InlineKeyboard, sendTgText, tg } from "../telegram";
import { now, randomToken } from "../utils";
import { aiCommandReply } from "./chat";
import { aiParseNote } from "./parse";
import { describeImage } from "./vision";

const PENDING_PREFIX = "pending_receipt:";
const PENDING_TTL_SEC = 600;

export type ParsedReceipt = {
  /** expense = money tx; note = text/document to save; mixed = both; unknown = unclear */
  kind: "expense" | "transfer" | "topup" | "note" | "mixed" | "unknown";
  amount: number | null;
  description: string;
  category: string;
  wallet: string;
  merchant: string;
  note: string;
  /** Full OCR / readable text for saving as a note */
  ocr_text: string;
  raw: string;
};

type PendingReceipt = ParsedReceipt & {
  exp: number;
  file_id: number | null;
};

/** Placeholder / failed OCR from vision models (never save these as notes). */
export function isBadOcr(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (t.length < 8) return true;
  if (/^(ocr(\s*text)?|n\/a|null|none|unknown|unreadable|không\s*(đọc|thấy)|no\s*text|image|photo)[.!]*$/i.test(t)) return true;
  if (/^\[?ảnh đính kèm/i.test(t)) return true;
  // English stub without Vietnamese content when we expect VN notes
  if (/^ocr\b/i.test(t) && t.length < 40) return true;
  return false;
}

export function isNoteCaption(caption: string): boolean {
  return /(?:ghi\s*chú|note\b|lưu\s*(?:lại|giúp)|checklist)/i.test(caption);
}

async function plainOcrText(c: Ctx, bytes: ArrayBuffer): Promise<string> {
  const raw = await describeImage(
    c,
    bytes,
    "Chép NGUYÊN VĂN mọi chữ đọc được trên ảnh, giữ từng dòng. "
      + "Không dịch, không tóm tắt, không viết 'OCR Text', không giải thích. "
      + "Nếu có gạch đầu dòng thì giữ nguyên. Chỉ trả về phần chữ trên ảnh.",
    900,
  );
  return raw.trim();
}

/** Vision extract: payment screenshots AND general notes/documents. */
export async function parseReceiptImage(c: Ctx, bytes: ArrayBuffer, caption = ""): Promise<ParsedReceipt> {
  const wallets = await listWalletBalances(c).catch(() => []);
  const walletNames = wallets.map((w) => `${w.name}${w.is_debt ? " (nợ)" : ""}`).join(", ") || "Tiền mặt, MoMo, Chuyển khoản";
  const cats = EXPENSE_CATEGORIES.join(", ");
  const wantNote = isNoteCaption(caption);

  const prompt =
    "Đọc TOÀN BỘ chữ trên ảnh (OCR thật). Ảnh có thể là: biên lai MoMo/ngân hàng/hóa đơn, ghi chú, checklist, mô tả OC/nhân vật, tài liệu.\n"
    + (caption ? `Chú thích người dùng: "${caption.slice(0, 200)}"\n` : "")
    + (wantNote ? "Người dùng muốn LƯU GHI CHÚ → ưu tiên chép đủ chữ trong ảnh vào ocr_text.\n" : "")
    + "Chỉ trả JSON hợp lệ, không markdown:\n"
    + '{"kind":"expense"|"transfer"|"topup"|"note"|"mixed"|"unknown",'
    + '"amount":number|null,"description":"...","category":"...","wallet":"...","merchant":"...","note":"...","ocr_text":"..."}\n'
    + "Quy tắc kind:\n"
    + "- expense: thanh toán/chi tiêu có số tiền\n"
    + "- note: ghi chú / danh sách / mô tả nhân vật / chữ cần lưu\n"
    + "- mixed: vừa có tiền vừa có chữ dài\n"
    + `- amount VND nguyên hoặc null. category một trong: ${cats}. wallet: ${walletNames}\n`
    + "ocr_text = chép nguyên văn chữ trên ảnh (bắt buộc nếu đọc được). "
    + "TUYỆT ĐỐI không ghi 'OCR Text' / 'N/A' / placeholder.";

  const raw = await describeImage(c, bytes, prompt, 900);
  let parsed = normalizeParsed(raw);

  // Second pass: plain OCR when structured output is garbage (common Llama vision failure).
  if (isBadOcr(parsed.ocr_text) || (wantNote && isBadOcr(parsed.ocr_text))) {
    try {
      const ocr = await plainOcrText(c, bytes);
      if (!isBadOcr(ocr)) {
        parsed = {
          ...parsed,
          kind: parsed.amount ? (wantNote || ocr.length > 200 ? "mixed" : parsed.kind === "unknown" ? "expense" : parsed.kind) : "note",
          ocr_text: ocr.slice(0, 4000),
          description: parsed.description && !isBadOcr(parsed.description)
            ? parsed.description
            : ocr.split("\n").map((l) => l.trim()).find((l) => l.length > 1)?.slice(0, 80) || "Từ ảnh",
        };
      }
    } catch (e) {
      console.error("plainOcrText", e);
    }
  }

  if (wantNote && !parsed.amount) parsed = { ...parsed, kind: "note" };
  return parsed;
}

function extractAmountFromText(text: string): number | null {
  // Prefer "Tổng tiền" / "Số tiền" lines
  const labeled = text.match(/(?:tổng\s*tiền|số\s*tiền|thanh\s*toán|amount)\s*[:：]?\s*([\d.,]+)\s*đ?/i);
  if (labeled) {
    const n = parseVnd(labeled[1] + "đ") ?? Number(labeled[1].replace(/[.,\s]/g, ""));
    if (n > 0) return Math.round(n);
  }
  const all = [...text.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*đ/gi)];
  let best = 0;
  for (const m of all) {
    const n = parseVnd(m[0]) ?? Number(m[1].replace(/[.,\s]/g, ""));
    if (n > best && n < 1e12) best = n;
  }
  return best > 0 ? best : null;
}

function looksLikePayment(text: string): boolean {
  return /(?:momo|zalopay|số\s*tiền|tổng\s*tiền|thanh\s*toán|phí\s*giao\s*dịch|mã\s*khách\s*hàng|nguồn\s*tiền|xác\s*nhận|điện\s*lực|hóa\s*đơn)/i.test(text);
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
    ocr_text: raw.slice(0, 2000),
    raw: raw.slice(0, 1200),
  };
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) {
    const amount = extractAmountFromText(raw);
    if (amount) {
      return {
        ...fallback,
        kind: "expense",
        amount,
        description: "Chi tiêu từ ảnh",
        category: guessBillCategory(raw, ""),
        ocr_text: raw.slice(0, 2000),
      };
    }
    if (raw.trim().length > 40) {
      return { ...fallback, kind: "note", ocr_text: raw.slice(0, 2000), description: raw.slice(0, 80) };
    }
    return fallback;
  }
  try {
    const j = JSON.parse(m[0]) as Record<string, unknown>;
    const kindRaw = String(j.kind ?? "unknown").toLowerCase();
    let kind: ParsedReceipt["kind"] =
      kindRaw === "expense" || kindRaw === "transfer" || kindRaw === "topup"
        || kindRaw === "note" || kindRaw === "mixed"
        ? kindRaw
        : "unknown";

    let amount: number | null = null;
    if (typeof j.amount === "number" && Number.isFinite(j.amount) && j.amount > 0) amount = Math.round(j.amount);
    else if (typeof j.amount === "string") amount = parseVnd(j.amount) ?? (Number(String(j.amount).replace(/[.,\s]/g, "")) || null);

    let ocr = String(j.ocr_text ?? j.ocr ?? "").trim();
    if (isBadOcr(ocr)) ocr = "";
    // Don't use raw JSON blob as note body
    if (!ocr && !isBadOcr(String(j.note ?? "")) && String(j.note ?? "").length > 40) {
      ocr = String(j.note).trim();
    }
    if (!amount) amount = extractAmountFromText(ocr) ?? extractAmountFromText(raw);

    const cat = String(j.category ?? "Khác").trim();
    let description = String(j.description ?? "").trim().slice(0, 200);
    if (isBadOcr(description)) description = "";
    const merchant = String(j.merchant ?? "").trim().slice(0, 120);
    const category = EXPENSE_CATEGORIES.find((x) => x.toLowerCase() === cat.toLowerCase())
      ?? guessBillCategory(description, merchant + " " + ocr);

    if (kind === "unknown" && amount) kind = "expense";
    if (kind === "unknown" && !amount && !isBadOcr(ocr) && ocr.length >= 12) kind = "note";
    if (kind === "expense" && amount && ocr.length > 280) kind = "mixed";
    if ((kind === "note" || kind === "unknown") && amount && looksLikePayment(ocr + " " + raw)) {
      kind = ocr.length > 200 ? "mixed" : "expense";
    }
    // kind=note but empty/bad OCR → unknown (force second pass)
    if ((kind === "note" || kind === "mixed") && isBadOcr(ocr)) kind = amount ? "expense" : "unknown";

    return {
      kind,
      amount,
      description: description || (amount ? "Chi tiêu từ ảnh" : (ocr.split("\n")[0] || "").slice(0, 80)),
      category,
      wallet: String(j.wallet ?? "").trim().slice(0, 80),
      merchant,
      note: String(j.note ?? "").trim().slice(0, 300),
      ocr_text: ocr.slice(0, 4000),
      raw: raw.slice(0, 1200),
    };
  } catch {
    const amount = extractAmountFromText(raw);
    if (amount) {
      return {
        ...fallback,
        kind: "expense",
        amount,
        description: "Chi tiêu từ ảnh",
        category: guessBillCategory(raw, ""),
      };
    }
    return fallback;
  }
}

function guessBillCategory(desc: string, merchant: string): string {
  const d = `${desc} ${merchant}`.toLowerCase();
  if (/điện|evn|điện\s*lực|power/.test(d)) return "Hóa đơn";
  if (/nước|cước|internet|wifi|viettel|vnpt|fpt|học\s*phí|đại\s*học|luật/.test(d)) return "Hóa đơn";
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
  const head =
    p.kind === "note" ? "Em đọc được nội dung ghi chú/tài liệu:"
    : p.kind === "topup" ? "Có vẻ là giao dịch nạp tiền:"
    : p.kind === "transfer" ? "Có vẻ là chuyển khoản:"
    : p.kind === "mixed" ? "Em đọc được giao dịch + nội dung chữ:"
    : "Em đọc được giao dịch:";

  const lines = [head];
  if (p.amount) lines.push(`• Số tiền: ${fmtVnd(p.amount)}`);
  if (p.description) lines.push(`• Mô tả: ${p.description}`);
  if (p.merchant) lines.push(`• Đơn vị: ${p.merchant}`);
  if (p.amount && p.category) lines.push(`• Danh mục: ${p.category}`);
  if (p.wallet) lines.push(`• Ví: ${p.wallet}`);
  if (p.ocr_text && (p.kind === "note" || p.kind === "mixed")) {
    const preview = p.ocr_text.replace(/\s+/g, " ").slice(0, 220);
    lines.push(`• Nội dung: ${preview}${p.ocr_text.length > 220 ? "…" : ""}`);
  }
  return lines.join("\n");
}

function hasUsableNote(p: ParsedReceipt): boolean {
  return !isBadOcr(p.ocr_text) && p.ocr_text.trim().length >= 12;
}

function buildKeyboard(id: string, p: ParsedReceipt): InlineKeyboard {
  const money = Boolean(p.amount && p.amount > 0);
  const noteable = hasUsableNote(p);

  if (money && noteable) {
    return [
      [
        { text: "Ghi chi tiêu", callback_data: `rx:y:${id}` },
        { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
      ],
      [
        { text: "Cả hai", callback_data: `rx:a:${id}` },
        { text: "Bỏ qua", callback_data: `rx:n:${id}` },
      ],
    ];
  }
  if (money) {
    const rows: InlineKeyboard = [[
      { text: "Ghi chi tiêu", callback_data: `rx:y:${id}` },
      { text: "Bỏ qua", callback_data: `rx:n:${id}` },
    ]];
    if (/hóa đơn|điện|nước|học/i.test(p.category + p.description + p.merchant)) {
      rows.push([{ text: "Ghi (Hóa đơn)", callback_data: `rx:b:${id}` }]);
    }
    return rows;
  }
  // note-only
  return [[
    { text: "Lưu ghi chú", callback_data: `rx:o:${id}` },
    { text: "Bỏ qua", callback_data: `rx:n:${id}` },
  ]];
}

/**
 * Analyze any image: payment → expense options; text/doc → note options; mixed → both.
 * `caption` helps force note intent ("ghi chú giúp a").
 * Returns true if handled (caller should not fall through to "đã lưu tệp").
 */
export async function handleReceiptImage(
  c: Ctx,
  owner: string,
  bytes: ArrayBuffer,
  fileId: number | null,
  caption = "",
): Promise<boolean> {
  if (getS(c, "ai_enabled") !== "1") return false;

  let parsed: ParsedReceipt;
  try {
    parsed = await parseReceiptImage(c, bytes, caption);
  } catch (e) {
    console.error("parseReceiptImage", e);
    return false;
  }

  const money = Boolean(parsed.amount && parsed.amount > 0 && getS(c, "life_enabled") === "1");
  let noteable = hasUsableNote(parsed);

  // Caption asks to save note but OCR still empty → one more plain OCR attempt
  if (!noteable && isNoteCaption(caption)) {
    try {
      const ocr = await plainOcrText(c, bytes);
      if (!isBadOcr(ocr)) {
        parsed = {
          ...parsed,
          kind: money ? "mixed" : "note",
          ocr_text: ocr.slice(0, 4000),
          description: ocr.split("\n").map((l) => l.trim()).find((l) => l.length > 1)?.slice(0, 80) || "Từ ảnh",
        };
        noteable = true;
      }
    } catch (e) {
      console.error("caption note ocr", e);
    }
  }

  if (!money && !noteable) {
    if (isNoteCaption(caption)) {
      await sendTgText(
        c,
        owner,
        "Em chưa đọc được chữ trong ảnh để lưu ghi chú. Anh gửi lại ảnh rõ chữ hơn hoặc gõ nội dung giúp em nhé.",
        "system",
      );
      return true;
    }
    return false;
  }

  if (!money && noteable) parsed = { ...parsed, kind: "note" };

  const id = randomToken(8);
  await savePending(c, id, { ...parsed, exp: now() + PENDING_TTL_SEC, file_id: fileId });

  const fact = summaryLines(parsed) + "\nAnh chọn thao tác bên dưới giúp em nhé.";
  const reply = await aiCommandReply(
    c,
    "Anh vừa gửi ảnh. Em đã đọc nội dung chữ thật trên ảnh (bám sát, không bịa):\n"
      + summaryLines(parsed)
      + "\nHãy hỏi ngắn gọn anh muốn ghi chi tiêu / lưu ghi chú / cả hai / bỏ qua — nhắc có nút bên dưới.",
    fact,
  );

  await sendTgText(c, owner, reply, "ai", buildKeyboard(id, parsed));
  return true;
}

async function saveAsNote(c: Ctx, pending: PendingReceipt): Promise<string> {
  const body = (pending.ocr_text || "").trim();
  if (isBadOcr(body)) throw new Error("Chưa đọc được chữ trong ảnh để lưu ghi chú");
  const parsed = await aiParseNote(c, body);
  // Prefer first meaningful OCR line as title (e.g. "OC"), never "OCR Text"
  const firstLine = body.split("\n").map((l) => l.replace(/^[-•*]\s*/, "").trim()).find((l) => l.length >= 2 && !isBadOcr(l));
  let title = (parsed.title && !isBadOcr(parsed.title) ? parsed.title : "")
    || (pending.description && !isBadOcr(pending.description) ? pending.description : "")
    || firstLine
    || "Từ ảnh";
  if (isBadOcr(title)) title = firstLine || "Từ ảnh";
  const noteBody = !isBadOcr(parsed.body) && parsed.body.trim() ? parsed.body : body;
  const n = await createNote(c, title, noteBody, pending.file_id ? [pending.file_id] : [], {
    kind: parsed.kind,
    color: parsed.color,
    pinned: parsed.pinned,
  });
  return `Đã lưu ghi chú #${n.id}: ${noteTitle(n.title, n.body)}` + (n.kind === "checklist" ? " (checklist)" : "") + ".";
}

async function saveAsExpense(c: Ctx, pending: PendingReceipt, categoryOverride?: string): Promise<string> {
  if (!(pending.amount && pending.amount > 0)) throw new Error("Chưa đọc được số tiền để ghi chi");
  if (getS(c, "life_enabled") !== "1") throw new Error("Sổ chi tiêu đang tắt");
  const category = categoryOverride || pending.category;
  const w = await resolveWallet(c, pending.wallet || "momo");
  const desc = pending.description || pending.merchant || "Chi tiêu từ ảnh";
  const [created] = await createExpenses(c, [{
    amount: pending.amount,
    description: desc,
    category,
    wallet_id: w.id,
    merchant: pending.merchant,
    note: pending.note || pending.ocr_text.slice(0, 200),
    source: "telegram_receipt",
    file_id: pending.file_id,
  }]);
  const bal = (await listWalletBalances(c)).find((x) => x.id === w.id);
  return `Đã ghi ${created?.code ?? "chi tiêu"}: ${desc} ${fmtVnd(pending.amount)} `
    + `(${category}) từ ví ${w.name}.`
    + (bal ? ` Số dư ${w.name}: ${fmtVnd(bal.current_balance)}.` : "");
}

/** Inline buttons `rx:<y|n|b|o|a>:<id>`. */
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
    const line = "Đã bỏ qua, không lưu.";
    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line }).catch(() => {});
    return "Đã bỏ qua";
  }

  try {
    const parts: string[] = [];
    if (act === "y" || act === "b" || act === "a") {
      parts.push(await saveAsExpense(c, pending, act === "b" ? "Hóa đơn" : undefined));
    }
    if (act === "o" || act === "a") {
      parts.push(await saveAsNote(c, pending));
    }
    if (!parts.length) return "Không hợp lệ";

    await clearPending(c, id);
    const line = parts.join("\n");
    if (msg) await tg(c, "editMessageText", undefined, { chat_id: msg.chat_id, message_id: msg.message_id, text: line.slice(0, 4000) }).catch(() => {});
    return act === "o" ? "Đã lưu ghi chú" : act === "a" ? "Đã ghi cả hai" : "Đã ghi sổ";
  } catch (e) {
    console.error("receipt confirm", e);
    return (e as Error).message || "Lỗi lưu";
  }
}
