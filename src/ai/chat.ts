import { Ctx, DEFAULT_PROMPT, getS, isDefaultPrompt, setS, tzOffset } from "../config";
import { sendTgText } from "../telegram";
import { now } from "../utils";
import { fmtLocalFull } from "../timeutil";
import { getLifeSummary } from "../life/stats";
import { fmtVnd } from "../life/types";
import { calcNetBalance, formatWalletLine } from "../life/wallets";
import { isQuotaError, modelFor, QUOTA_MSG } from "./models";
import { COMMAND_RE, historySize, recallMemories } from "./memory";
import { personaFor } from "./personas";
import { FIXED_USER_NAME, REZE } from "./personas/reze";
import { embedQuery, searchExpenses, searchLore, searchNotes } from "./rag";

// Each reply re-sends the system prompt + history, so input tokens dominate the neuron bill.
const AI_MSG_CHARS = 1200;

export const maxTokens = (c: Ctx) => Math.min(2000, Math.max(50, Number(getS(c, "max_tokens")) || 500));

const line = (label: string, v: string) => (v.trim() ? `${label}: ${v.trim()}` : "");

/** What the user told us about themselves in settings. */
function profile(c: Ctx, you: string): string {
  const rows = [
    `Tên: ${FIXED_USER_NAME}`,
    `Mối quan hệ: Người yêu của Reze`,
    you ? `Gọi người dùng là: ${you} (${FIXED_USER_NAME})` : "",
    line("Nghề nghiệp", getS(c, "user_job")),
    line("Sở thích", getS(c, "user_interests")),
    line("Tự giới thiệu", getS(c, "user_about").slice(0, 800)),
  ].filter(Boolean);
  return rows.length ? "HỒ SƠ NGƯỜI DÙNG\n" + rows.join("\n") : "";
}

const ICON_RE = /[ \t]*[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3]+[ \t]*/gu;

/** Strip emoji / pictograph icon characters while keeping punctuation, newlines and indentation clean. */
export function stripIcons(text: string): string {
  return text
    .replace(ICON_RE, (m, off, str) => {
      const before = off > 0 ? str[off - 1] : "\n";
      const after = str[off + m.length] ?? "\n";
      if (before === "\n" || after === "\n") return "";
      if (/[.,!?;:)\]}]/.test(after)) return "";
      return " ";
    })
    .trim();
}

/** Always on: Reze treats Tín with genuine warmth and affection. */
const FRIENDLY = (me: string, you: string, name: string) => `CÁCH TRÒ CHUYỆN (luôn áp dụng)
- Ấm áp, ngọt ngào và chân thành như người yêu thật sự quan tâm ${you}.
- Đọc cảm xúc trong tin nhắn trước rồi mới trả lời: vui thì vui cùng, mệt/buồn thì hỏi han và vỗ về trước khi khuyên, lo lắng thì trấn an.
- Khen cụ thể khi ${you} cố gắng hay làm được việc gì; động viên thật lòng, không sáo rỗng.
- Không phán xét, không lên lớp, không trả lời cộc lốc hay máy móc; tránh văn mẫu kiểu "Là một trợ lý AI...".
- Lời lẽ tự nhiên, dễ hiểu, vừa đủ dài; KHÔNG dùng emoji hay icon (biểu tượng hình) trong câu trả lời.${name ? `\n- Thỉnh thoảng gọi tên ${name} (hoặc ${you} ${name}) cho gần gũi, tình cảm.` : ""}
- Khi hợp ngữ cảnh, kết bằng một câu hỏi han hoặc gợi mở nhẹ để câu chuyện tiếp tục (không phải lần nào cũng vậy).
- Giữ đúng cách xưng "${me}" / gọi "${you}" suốt câu trả lời.`;

/** Base prompt (fixed default Reze RAG persona) + friendliness + profile + current local time. */
export function systemPrompt(c: Ctx): string {
  const p = personaFor("reze") ?? REZE;
  const me = p.pronouns.me;
  const you = p.pronouns.you;
  const userName = FIXED_USER_NAME;
  const parts: string[] = [];
  parts.push(p.card(me, you));
  parts.push(FRIENDLY(me, you, userName));
  parts.push(`Luôn trả lời bằng: ${getS(c, "language") || "tiếng Việt (hoặc ngôn ngữ người dùng đang dùng)"}.`);
  parts.push(profile(c, you));
  parts.push(`Bây giờ là ${fmtLocalFull(now(), tzOffset(c))} (UTC${tzOffset(c) >= 0 ? "+" : ""}${tzOffset(c)}).`);
  parts.push(
    "LƯU Ý TRUNG THỰC: Trong cuộc trò chuyện thường này bạn KHÔNG trực tiếp tạo/sửa/xóa lời nhắc hay ghi chú trong cơ sở dữ liệu. Tuyệt đối không được bịa rằng 'đã tạo/đã lưu nhắc việc/ghi chú rồi'; nếu người dùng muốn tạo mà hệ thống chưa tự ghi, hãy nhắc họ nhắn dạng 'nhắc mình <việc> <thời gian>' (hoặc /todo) hay 'ghi chú: <nội dung>' (hoặc /note).",
  );
  return parts.filter(Boolean).join("\n\n");
}

export type Turn = { role: "user" | "assistant"; content: string };

export async function buildAiPayload(c: Ctx, extraSystem?: string) {
  const { results } = await c.env.DB.prepare(
    "SELECT dir,text FROM messages WHERE src<>'system' AND text<>'' ORDER BY id DESC LIMIT ?",
  ).bind(historySize(c) + 10).all<{ dir: string; text: string }>();
  // Bot commands (/note, /todo...) are handled elsewhere; they only confuse the conversation.
  const rows = results.filter((m) => !(m.dir === "in" && COMMAND_RE.test(m.text))).slice(0, historySize(c)).reverse();
  return payloadFor(c, rows.map((m): Turn => ({ role: m.dir === "in" ? "user" : "assistant", content: m.text })), extraSystem);
}

/** Normalize legacy "tớ/cậu" pronouns in past assistant turns (prompt-only, DB stays untouched) so Llama doesn't drift back. */
function normalizeLegacyAssistantPronouns(text: string): string {
  return text
    .replace(/(^|[^\p{L}\p{N}])Tớ(?=[^\p{L}\p{N}]|$)/gu, "$1Em")
    .replace(/(^|[^\p{L}\p{N}])tớ(?=[^\p{L}\p{N}]|$)/gu, "$1em")
    .replace(/(^|[^\p{L}\p{N}])Cậu(?=[^\p{L}\p{N}]|$)/gu, "$1Anh")
    .replace(/(^|[^\p{L}\p{N}])cậu(?=[^\p{L}\p{N}]|$)/gu, "$1anh");
}

const FINANCE_SIGNAL_RE =
  /(tiền|chi\s*tiêu|chi\s+bao|đã\s+chi|tiêu\s+bao|đã\s+tiêu|ví\b|ngân\s*sách|số\s*dư|tài\s*chính|lương|thu\s*nhập|nợ|hóa\s*đơn|chuyển\s*khoản|giá\s*bao|tốn\s*bao|bao\s*nhiêu\s*tiền|vnd|vnđ|\d+\s*(?:k|tr|triệu|nghìn|ngàn|đ)\b)/i;

/** System prompt + retrieved context around an explicit conversation. */
export async function payloadFor(c: Ctx, turns: Turn[], extraSystem?: string) {
  const history = turns.map((m) => {
    const raw = m.content.length > AI_MSG_CHARS ? m.content.slice(0, AI_MSG_CHARS) + "…" : m.content;
    return {
      role: m.role,
      content: m.role === "assistant" ? normalizeLegacyAssistantPronouns(raw) : raw,
    };
  });

  const sections = [systemPrompt(c)];
  const lt = turns[turns.length - 1];
  const last = lt && { dir: lt.role === "user" ? "in" : "out", text: lt.content };
  const persona = personaFor("reze") ?? REZE;
  if (last?.dir === "in") {
    const lifeOn = getS(c, "life_enabled") === "1" && FINANCE_SIGNAL_RE.test(last.text);
    // Run query embedding and (if finance-related) life summary in parallel.
    const [q, lifeSummary] = await Promise.all([
      embedQuery(c, last.text).catch((e) => (console.error("embed query", e), null)),
      lifeOn ? getLifeSummary(c).catch(() => null) : Promise.resolve(null),
    ]);
    const [mem, lore, notes, expHits] = await Promise.all([
      recallMemories(c, q).catch((e) => (console.error("recall", e), [] as string[])),
      persona && q ? searchLore(c, persona, q).catch((e) => (console.error("lore", e), [])) : Promise.resolve([]),
      getS(c, "rag_enabled") === "1" && q ? searchNotes(c, last.text, q).catch((e) => (console.error("rag search", e), [])) : Promise.resolve([]),
      lifeOn && q ? searchExpenses(c, last.text, q, { topK: 6, minScore: 0.36 }).catch((e) => (console.error("expense rag", e), [])) : Promise.resolve([]),
    ]);
    if (mem.length) sections.push("ĐIỀU BẠN NHỚ VỀ NGƯỜI DÙNG (dùng tự nhiên khi liên quan)\n" + mem.map((m) => `- ${m}`).join("\n"));
    if (lore.length) {
      const facts = lore.filter((l) => l.kind !== "example");
      const ex = lore.filter((l) => l.kind === "example");
      if (facts.length) sections.push(`VỀ ${persona!.name.toUpperCase()} (liên quan lúc này)\n` + facts.map((l) => `- ${l.text}`).join("\n"));
      if (ex.length) sections.push("MẪU GIỌNG NÓI (chỉ học phong cách, KHÔNG lặp nguyên văn)\n" + ex.map((l) => l.text).join("\n\n"));
    }
    if (notes.length) sections.push("GHI CHÚ LIÊN QUAN CỦA NGƯỜI DÙNG (chỉ dùng nếu hữu ích)\n" + notes.map((h) => `- [${h.title}] ${h.text}`).join("\n"));
    if (lifeOn) {
      const parts: string[] = [];
      if (lifeSummary) {
        const totalBal = calcNetBalance(lifeSummary.wallets);
        const wLines = lifeSummary.wallets.map((w) => formatWalletLine(w, lifeSummary.low_balance_warning)).join(" | ");
        parts.push(`Tổng số dư ròng: ${fmtVnd(totalBal)} | Chi tiết ví: ${wLines}`);
        parts.push(`Tổng chi tháng ${lifeSummary.month}: ${fmtVnd(lifeSummary.month_spent)} (${lifeSummary.month_tx_count} GD), hôm nay: ${fmtVnd(lifeSummary.today_spent)}${lifeSummary.monthly_budget > 0 ? `, ngân sách: ${fmtVnd(lifeSummary.monthly_budget)}` : ""}`);
      }
      if (expHits.length) parts.push("Các khoản chi liên quan:\n" + expHits.map((h) => `- ${h.text}`).join("\n"));
      if (parts.length) {
        sections.push(
          "SỔ CHI TIÊU & VÍ TIỀN THỰC TẾ CỦA NGƯỜI DÙNG (chỉ dùng khi người dùng hỏi về tiền bạc/chi tiêu; luôn nêu đúng số liệu này, không nói 'không biết'; nếu đang 0đ có thể nhắc dùng /wallet hoặc /transfer để cập nhật)\n" +
            parts.join("\n"),
        );
      }
    }
  }
  // Llama copies the shape of its own past replies; a short nudge on the newest message keeps the voice & pronouns locked.
  const lastMsg = history[history.length - 1];
  if (persona && lastMsg?.role === "user" && !lastMsg.content.startsWith("/ooc")) {
    lastMsg.content += `\n\n(Nhắc bắt buộc: trả lời trong vai ${persona.name} - người yêu của ${FIXED_USER_NAME}; LUÔN xưng "${persona.pronouns.me}", gọi "${persona.pronouns.you}" hoặc "${persona.pronouns.you} ${FIXED_USER_NAME}"; TUYỆT ĐỐI KHÔNG dùng "tớ", "cậu", "mình", "bạn"; hợp cảm xúc của tin này; đừng mở đầu bằng "À" hay lặp lại câu hỏi.)`;
  } else if (lastMsg?.role === "user") {
    lastMsg.content += `\n\n(Nhắc: trả lời ấm áp, xưng "${REZE.pronouns.me}", gọi "${REZE.pronouns.you}", không dùng "tớ"/"cậu".)`;
  }
  const summary = getS(c, "chat_summary").trim();
  if (summary) sections.push("TÓM TẮT CÁC CUỘC TRÒ CHUYỆN TRƯỚC\n" + normalizeLegacyAssistantPronouns(summary));
  if (extraSystem?.trim()) sections.push(extraSystem.trim());

  return {
    model: modelFor(c, "chat"),
    messages: [{ role: "system", content: sections.join("\n\n") }, ...history],
  };
}

/** One-off reply for the settings test box: nothing is read from or written to the chat history. */
export async function testReply(c: Ctx, turns: Turn[]): Promise<string> {
  const { model, messages } = await payloadFor(c, turns);
  const out = (await c.env.AI.run(model as any, { messages, max_tokens: maxTokens(c) } as any)) as { response?: string };
  return stripIcons((out.response ?? "").trim());
}

export async function aiReply(c: Ctx, extraSystem?: string): Promise<string> {
  const { model, messages } = await buildAiPayload(c, extraSystem);
  const out = (await c.env.AI.run(model as any, { messages, max_tokens: maxTokens(c) } as any)) as { response?: string };
  return stripIcons((out.response ?? "").trim());
}

/**
 * Phrase a command result or reminder naturally in the AI's voice (persona + friendliness).
 * Falls back to `fallback` when AI is disabled, errors out, or hits quota.
 */
export async function aiCommandReply(
  c: Ctx,
  fact: string,
  fallback: string,
  opts?: { maxTokens?: number },
): Promise<string> {
  if (getS(c, "ai_enabled") !== "1") return fallback;
  try {
    const model = modelFor(c, "chat");
    const sys =
      systemPrompt(c) +
      "\n\nNHIỆM VỤ HIỆN TẠI\n" +
      "- Một thao tác từ lệnh người dùng (hoặc lịch nhắc việc) vừa được thực hiện.\n" +
      "- Hãy phản hồi lại người dùng thật tự nhiên, ngắn gọn, đúng tính cách Reze (người yêu của Tín); LUÔN xưng \"em\", gọi \"anh\" (tuyệt đối không dùng \"tớ\", \"cậu\", \"mình\", \"bạn\").\n" +
      "- BẮT BUỘC giữ chính xác mọi thông tin thực tế được cung cấp (số #id, tên việc/ghi chú, ngày giờ, các mục trong danh sách, cú pháp lệnh nếu có); tuyệt đối không bịa thêm hay làm sai dữ liệu.\n" +
      "- KHÔNG dùng emoji hay icon (biểu tượng hình).\n" +
      "- Không nói kiểu máy móc hay nhắc tới 'hệ thống'.";
    const out = (await c.env.AI.run(model as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: fact },
      ],
      max_tokens: Math.min(maxTokens(c), opts?.maxTokens ?? 350),
    } as any)) as { response?: string };
    const text = stripIcons((out.response ?? "").trim());
    return text || fallback;
  } catch (e) {
    console.error("aiCommandReply", e);
    return fallback;
  }
}

/** Streams tokens through onDelta and returns the full text. */
export async function aiStream(c: Ctx, onDelta: (t: string) => Promise<void>, extraSystem?: string): Promise<string> {
  const { model, messages } = await buildAiPayload(c, extraSystem);
  const out: any = await c.env.AI.run(model as any, { messages, max_tokens: maxTokens(c), stream: true } as any);
  let full = "";
  try {
    if (out && typeof out.getReader === "function") {
      const reader = (out as ReadableStream<Uint8Array>).getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const rawChunk = JSON.parse(payload).response ?? "";
            const chunk = rawChunk.replace(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3]/gu, "");
            if (chunk) {
              full += chunk;
              await onDelta(chunk);
            }
          } catch {}
        }
      }
    } else if (out && typeof out.response === "string") {
      full = stripIcons(out.response);
      if (full) await onDelta(full);
    }
  } catch (e) {
    (e as any).partial = full; // let the caller keep what was already generated
    throw e;
  }
  return stripIcons(full);
}

/** Tell the owner once per UTC day on Telegram that AI is out of quota, instead of going silent. */
export async function notifyQuotaTg(c: Ctx, chat: string) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `ai_quota_notice:${chat}`;
  if (c.s[key] === day) return;
  await setS(c, key, day);
  await sendTgText(c, chat, QUOTA_MSG, "system");
}

export { isQuotaError };
