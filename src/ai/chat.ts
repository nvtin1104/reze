import { Ctx, getS, setS, tzOffset } from "../config";
import { sendTgAudio, sendTgText, tg } from "../telegram";
import { now } from "../utils";
import { fmtLocalFull } from "../timeutil";
import { getLifeSummary } from "../life/stats";
import { fmtVnd } from "../life/types";
import { calcNetBalance, formatWalletLine } from "../life/wallets";
import { detectChatIntent } from "./intent";
import { synthesize } from "./audio";
import { aiText } from "./json";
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
- Đọc Ý ĐỒ + cảm xúc trước khi trả lời: tin ngắn/"còn.../vậy..." thường nối tiếp tin trước; đừng trả lời lạc đề.
- Vui thì vui cùng; mệt/buồn thì hỏi han và vỗ về trước khi khuyên; lo lắng thì trấn an.
- Trả lời đúng trọng tâm trước (1 ý chính), rồi mới mở rộng hoặc hỏi thêm nếu cần.
- Khen cụ thể khi ${you} cố gắng; động viên thật lòng, không sáo rỗng.
- Không phán xét, không lên lớp, không trả lời cộc lốc hay máy móc; tránh văn mẫu kiểu "Là một trợ lý AI...".
- Lời lẽ tự nhiên, dễ hiểu, vừa đủ dài; KHÔNG dùng emoji hay icon trong câu trả lời.${name ? `\n- Thỉnh thoảng gọi tên ${name} (hoặc ${you} ${name}) cho gần gũi.` : ""}
- Chỉ hỏi ngược khi thật sự cần làm rõ; đừng kết mọi câu bằng câu hỏi.
- Giữ đúng cách xưng "${me}" / gọi "${you}" suốt câu trả lời.
- Nếu có khối ngữ cảnh (trí nhớ/ghi chú/sổ chi tiêu) thì chỉ dùng phần thật sự liên quan; không đọc lại cả danh sách.`;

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
    "LƯU Ý TRUNG THỰC: Hệ thống action ghi sổ chi tiêu / ví / việc / ghi chú / trí nhớ trước khi tới lượt chat, và có toàn quyền ghi khi anh kể một khoản (vd \"10k tiền mua nước\"). " +
      "Trong lượt chat thuần túy: không bịa rằng đã lưu/đã nạp/đã tạo gì đó; không bịa số liệu. " +
      "Nếu có khối SỔ CHI TIÊU & VÍ thì chỉ nêu đúng số liệu đó. " +
      "Đừng bảo anh tự vào sổ kiểm tra một khoản vừa nhắn — việc ghi do action làm. " +
      "Khi được cung cấp KẾT QUẢ THAO TÁC thật (đã ghi / đã tạo danh mục), hãy báo là đã xong, bám đúng fact, không phủ nhận.",
  );
  return parts.filter(Boolean).join("\n\n");
}

export type Turn = { role: "user" | "assistant"; content: string };

export async function buildAiPayload(c: Ctx, extraSystem?: string) {
  const { results } = await c.env.DB.prepare(
    "SELECT dir,text FROM messages WHERE src<>'system' AND text<>'' ORDER BY id DESC LIMIT ?",
  ).bind(historySize(c) + 10).all<{ dir: string; text: string }>();
  // Legacy slash traffic is not conversation; keep it out of the model history.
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
  let intentHint = "";
  if (last?.dir === "in") {
    const intent = detectChatIntent(turns, last.text);
    intentHint = intent.replyHint;
    const lifeOn = getS(c, "life_enabled") === "1" && intent.wantFinance;
    const ragOn = getS(c, "rag_enabled") === "1" && intent.wantNotes;
    const qText = intent.retrievalQuery;

    const [q, lifeSummary] = await Promise.all([
      embedQuery(c, qText).catch((e) => (console.error("embed query", e), null)),
      lifeOn ? getLifeSummary(c).catch(() => null) : Promise.resolve(null),
    ]);
    const [mem, lore, notes, expHits] = await Promise.all([
      recallMemories(c, q).catch((e) => (console.error("recall", e), [] as string[])),
      persona && intent.wantLore && q ? searchLore(c, persona, q).catch((e) => (console.error("lore", e), [])) : Promise.resolve([]),
      ragOn && q ? searchNotes(c, qText, q).catch((e) => (console.error("rag search", e), [])) : Promise.resolve([]),
      lifeOn && q ? searchExpenses(c, qText, q, { topK: 6, minScore: 0.34 }).catch((e) => (console.error("expense rag", e), [])) : Promise.resolve([]),
    ]);

    sections.push(`Ý ĐỒ TIN HIỆN TẠI: ${intent.kind}\n- ${intent.replyHint}`);

    if (mem.length) {
      sections.push(
        "ĐIỀU BẠN NHỚ VỀ NGƯỜI DÙNG (chỉ lồng vào khi thật sự liên quan, đừng liệt kê)\n" +
          mem.map((m) => `- ${m}`).join("\n"),
      );
    }
    if (lore.length) {
      const facts = lore.filter((l) => l.kind !== "example");
      const ex = lore.filter((l) => l.kind === "example");
      if (facts.length) sections.push(`VỀ ${persona!.name.toUpperCase()} (liên quan lúc này)\n` + facts.map((l) => `- ${l.text}`).join("\n"));
      if (ex.length) sections.push("MẪU GIỌNG NÓI (chỉ học phong cách, KHÔNG lặp nguyên văn)\n" + ex.map((l) => l.text).join("\n\n"));
    }
    if (notes.length) {
      sections.push(
        "GHI CHÚ LIÊN QUAN (ưu tiên dùng nếu khớp câu hỏi; không bịa thêm ngoài các mục này)\n" +
          notes.map((h) => `- [${h.title}] ${h.text}`).join("\n"),
      );
    }
    if (lifeOn) {
      const parts: string[] = [];
      if (lifeSummary) {
        const totalBal = calcNetBalance(lifeSummary.wallets);
        const wLines = lifeSummary.wallets.map((w) => formatWalletLine(w, lifeSummary.low_balance_warning)).join(" | ");
        parts.push(`Tổng số dư ròng: ${fmtVnd(totalBal)} | Chi tiết ví: ${wLines}`);
        parts.push(
          `Tổng chi tháng ${lifeSummary.month}: ${fmtVnd(lifeSummary.month_spent)} (${lifeSummary.month_tx_count} GD), hôm nay: ${fmtVnd(lifeSummary.today_spent)}` +
            (lifeSummary.monthly_budget > 0 ? `, ngân sách: ${fmtVnd(lifeSummary.monthly_budget)}` : ""),
        );
      }
      if (expHits.length) parts.push("Các khoản chi liên quan:\n" + expHits.map((h) => `- ${h.text}`).join("\n"));
      if (parts.length) {
        sections.push(
          "SỔ CHI TIÊU & VÍ (chỉ khi câu chuyện đang về tiền; nêu đúng số liệu, không bịa; nếu 0đ có thể nhắc cập nhật trên web)\n" +
            parts.join("\n"),
        );
      }
    }
  }

  // Soft voice lock + intent hint on the newest user turn (avoid a heavy mandatory block).
  const lastMsg = history[history.length - 1];
  if (persona && lastMsg?.role === "user" && !lastMsg.content.startsWith("/ooc")) {
    lastMsg.content +=
      `\n\n(Giọng: trong vai ${persona.name}, xưng "${persona.pronouns.me}", gọi "${persona.pronouns.you}"/` +
      `"${persona.pronouns.you} ${FIXED_USER_NAME}"; không dùng "tớ"/"cậu"/"mình"/"bạn".` +
      (intentHint ? ` ${intentHint}` : " Trả lời đúng ý tin này.") +
      `)`;
  } else if (lastMsg?.role === "user") {
    lastMsg.content +=
      `\n\n(Giọng ấm áp, xưng "${REZE.pronouns.me}", gọi "${REZE.pronouns.you}".` +
      (intentHint ? ` ${intentHint}` : "") +
      `)`;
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
  return stripIcons(aiText(out));
}

export async function aiReply(c: Ctx, extraSystem?: string): Promise<string> {
  const { model, messages } = await buildAiPayload(c, extraSystem);
  const out = (await c.env.AI.run(model as any, { messages, max_tokens: maxTokens(c) } as any)) as { response?: string };
  return stripIcons(aiText(out));
}

/** Temporary kill-switch: bot replies are text-only until voice clone / TTS is ready. */
export const VOICE_REPLY_DISABLED = true;

/**
 * Deliver an AI reply on Telegram: optional Aura-2 TTS voice + text.
 * Falls back to plain text if TTS fails.
 * Voice path is currently forced off (`VOICE_REPLY_DISABLED`).
 */
export async function deliverAiReply(c: Ctx, chat: string, reply: string): Promise<void> {
  if (!VOICE_REPLY_DISABLED && getS(c, "reply_as_voice") === "1") {
    try {
      const tts = await synthesize(c, reply);
      const alsoText = getS(c, "tts_also_text") !== "0";
      const name = getS(c, "bot_name") || "Reze";
      await sendTgAudio(c, chat, tts.bytes, {
        mime: tts.mime,
        title: name,
        performer: name,
        caption: alsoText ? reply.slice(0, 1024) : undefined,
        historyText: reply,
        src: "ai",
      });
      if (alsoText && reply.length > 1024) {
        await tg(c, "sendMessage", undefined, { chat_id: chat, text: reply.slice(0, 4000) });
      }
      return;
    } catch (e) {
      console.error("tts reply", e);
    }
  }
  await sendTgText(c, chat, reply, "ai");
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
      "- Một sự kiện vừa xảy ra (nhắc việc/đăng nhập/lưu tệp...). Hãy phản hồi tự nhiên, ngắn gọn đúng giọng Reze.\n" +
      "- LUÔN xưng \"em\", gọi \"anh\" (không dùng \"tớ\", \"cậu\", \"mình\", \"bạn\").\n" +
      "- Giữ chính xác mọi thông tin thực tế được cung cấp; không bịa thêm.\n" +
      "- Nếu fact nói đã ghi / đã nạp / đã tạo danh mục: báo là ĐÃ làm xong. Không bảo anh tự kiểm tra sổ.\n" +
      "- Không dùng emoji/icon; không nói kiểu máy móc hay nhắc 'hệ thống'.";
    const out = (await c.env.AI.run(model as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: fact },
      ],
      max_tokens: Math.min(maxTokens(c), opts?.maxTokens ?? 350),
    } as any)) as { response?: string };
    const text = stripIcons(aiText(out));
    return text || fallback;
  } catch (e) {
    console.error("aiCommandReply", e);
    return fallback;
  }
}

const SAY_TASK: Record<"done" | "ask" | "missing", string> = {
  done: "Việc dưới đây ĐÃ làm xong. Báo lại anh như người yêu nhắn tin: 1-2 câu ngắn, không gạch đầu dòng.",
  ask: "Em vừa đọc/phân tích xong nhưng CHƯA ghi gì. Kể ngắn điều em thấy (1-2 câu) rồi hỏi anh có muốn lưu không. Đừng liệt kê nút.",
  missing: "Anh muốn làm việc dưới đây nhưng còn thiếu thông tin. Chỉ hỏi đúng phần còn thiếu, 1 câu tự nhiên. Không đưa ví dụ cú pháp.",
};

/** Money figures in `facts` the reply must keep, as digits ("45.000đ" → "45000"). Balances may be left out. */
export function moneyFigures(facts: string): string[] {
  const out: string[] = [];
  for (const m of facts.matchAll(/(\d{1,3}(?:\.\d{3})+|\d+)đ/g)) {
    const before = facts.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (/số\s*dư|còn\s*lại/i.test(before)) continue;
    out.push(m[1].replace(/\./g, ""));
  }
  return out;
}

/** The reply states `n` either in full ("45.000đ", "45000") or as thousands ("45k", "45 nghìn"). */
export function statesAmount(reply: string, n: string): boolean {
  const flat = reply.toLowerCase().replace(/[.,\s](?=\d{3}\b)/g, "");
  if (flat.includes(n)) return true;
  const v = Number(n);
  if (v % 1000 !== 0) return false;
  return new RegExp(`(?<!\\d)${v / 1000}\\s*(?:k|nghìn|ngàn|cành)(?![\\p{L}])`, "u").test(flat);
}

/**
 * Turn a result into a short Reze-voiced line. The AI may rephrase, never renumber:
 * if any amount from `facts` is missing from the reply (or changed), `fallback` is sent instead.
 */
export async function sayResult(
  c: Ctx,
  kind: "done" | "ask" | "missing",
  facts: string,
  fallback: string,
): Promise<string> {
  const reply = await aiCommandReply(
    c,
    SAY_TASK[kind]
      + "\nGiữ nguyên từng số tiền, tên ví, mã giao dịch. Số dư ví chỉ nhắc khi thấp hoặc âm."
      + "\nThông tin:\n" + facts,
    fallback,
    { maxTokens: 200 },
  );
  if (reply === fallback) return reply;
  return moneyFigures(facts).every((n) => statesAmount(reply, n)) ? reply : fallback;
}

/**
 * Answer a manage result (from text or a slash command):
 * a write is told in a short line, a lookup is told in full, a missing piece is asked for,
 * and a destructive action gets the Xác nhận / Hủy buttons.
 */
export async function replyManaged(c: Ctx, owner: string, managed: Managed): Promise<void> {
  const reply = await managedText(c, managed);
  if (managed.needConfirm) {
    await sendTgText(c, owner, reply, "ai", [[
      { text: "Xác nhận", callback_data: "ax:y" },
      { text: "Hủy", callback_data: "ax:n" },
    ]]);
    return;
  }
  await deliverAiReply(c, owner, reply);
}

type Managed = { facts: string; needConfirm?: boolean; missing?: string; readonly?: boolean };

/** The words of a manage result, the same on Telegram and on the web. */
export async function managedText(c: Ctx, managed: Managed): Promise<string> {
  if (managed.needConfirm) {
    return sayResult(c, "ask", managed.facts, `${managed.facts}\nAnh bấm Xác nhận, hoặc nhắn có/không giúp em nha.`);
  }
  if (managed.missing) return sayResult(c, "missing", managed.missing, managed.facts);
  // Lookups (số dư, danh sách việc, tìm ghi chú) are the answer itself: keep every line.
  return managed.readonly
    ? aiCommandReply(
      c,
      "Anh vừa hỏi, đây là số liệu thật trong sổ. Trả lời tự nhiên, đủ ý, giữ đúng từng con số, không bịa thêm:\n" + managed.facts,
      managed.facts,
    )
    : sayResult(c, "done", managed.facts, managed.facts);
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
            const rawChunk = String(JSON.parse(payload).response ?? ""); // a lone figure can arrive as a number
            const chunk = rawChunk.replace(/[\p{Extended_Pictographic}\uFE0E\uFE0F\u200D\u20E3]/gu, "");
            if (chunk) {
              full += chunk;
              await onDelta(chunk);
            }
          } catch {}
        }
      }
    } else if (out) {
      full = stripIcons(aiText(out));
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
