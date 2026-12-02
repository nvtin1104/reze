import { modelFor } from "./ai/models";
import { Ctx, getS } from "./config";
import {
  handleExpenseInput,
  handleStatsInput,
  handleTransferInput,
  handleWalletInput,
} from "./life/ai";
import { handleTodoInput } from "./todoActions";

export function lifeEnabled(c: Ctx): boolean {
  return getS(c, "life_enabled") !== "0";
}

export type ChatActionKind = "chat" | "expense" | "transfer" | "todo" | "wallet" | "stats";

/** Drop legacy slash prefixes so old habits still work as natural chat. */
export function stripLegacySlash(text: string): string {
  return text
    .replace(
      /^\/(?:chi|spend|expense|nap|transfer|topup|vi|wallet|thongke|stats|todo)(?:@\w+)?\s*/i,
      "",
    )
    .trim();
}

const SMALLTALK_FAST =
  /^(?:chào|hello|hi|hey|ê+|ơi+|yo+|hii+|helo+|cảm\s*ơn|thanks|ok+|oke+|ừ+|uh+|hmm+)(?:\s+(?:em|anh|reze))?[\s!~.]*$/i;

function runJsonAction(raw: string): ChatActionKind {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return "chat";
  try {
    const j = JSON.parse(m[0]) as { action?: string };
    const a = String(j.action ?? "chat").toLowerCase();
    if (a === "expense" || a === "transfer" || a === "todo" || a === "wallet" || a === "stats" || a === "chat") {
      return a;
    }
  } catch {
    /* ignore */
  }
  return "chat";
}

/**
 * Classify a user utterance into a write/query action vs free chat.
 * Uses the cheap parse model — no slash commands.
 */
export async function classifyChatAction(c: Ctx, text: string): Promise<ChatActionKind> {
  const t = text.trim();
  if (!t) return "chat";
  if (SMALLTALK_FAST.test(t) || t.length <= 2) return "chat";

  // Life module off → never route finance writes/queries to life handlers.
  const lifeOn = lifeEnabled(c);

  const sys =
    "Bạn là bộ phân loại ý định tin nhắn tiếng Việt cho trợ lý cá nhân.\n" +
    "Chỉ trả về JSON: {\"action\":\"chat\"|\"expense\"|\"transfer\"|\"todo\"|\"wallet\"|\"stats\"}.\n" +
    "Quy tắc:\n" +
    '- "expense": muốn GHI / lưu một hoặc nhiều khoản CHI (có món + số tiền), kể cả ảnh hóa đơn kèm chú thích tiền.\n' +
    '- "transfer": nạp/rút/chuyển ví, nhận lương/thưởng, trả nợ ví trả sau.\n' +
    '- "todo": đặt nhắc việc / tạo việc có (hoặc cần) giờ nhắc.\n' +
    '- "wallet": xem số dư ví, hoặc đối soát số dư thực tế ("momo còn 120k").\n' +
    '- "stats": xem thống kê/tổng chi tháng, báo cáo chi tiêu (KHÔNG phải ghi khoản mới).\n' +
    '- "chat": hỏi đáp, tâm sự, giải thích, hỏi kiến thức, hoặc câu không rõ ràng cần trò chuyện.\n' +
    "Không chọn expense nếu chỉ HỎI đã tiêu bao nhiêu / còn ngân sách bao nhiêu (dùng stats hoặc chat).\n" +
    "Không chọn todo nếu chỉ nói nhớ người yêu / nhớ anh (cảm xúc).";

  try {
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: t.slice(0, 800) },
      ],
      max_tokens: 40,
    } as any)) as { response?: string };
    let action = runJsonAction(out.response ?? "");
    if (!lifeOn && (action === "expense" || action === "transfer" || action === "wallet" || action === "stats")) {
      return "chat";
    }
    return action;
  } catch (e) {
    console.error("classifyChatAction", e);
    return "chat";
  }
}

/**
 * Run the matched action handler. Returns true if an action consumed the turn
 * (caller should skip free-form chat reply).
 */
export async function dispatchChatAction(
  c: Ctx,
  owner: string,
  text: string,
  opts?: { fileId?: number | null; hasImage?: boolean },
): Promise<boolean> {
  const cleaned = stripLegacySlash(text);
  if (!cleaned) return false;

  const action = await classifyChatAction(c, cleaned);
  if (action === "chat") return false;

  if (action === "todo") {
    await handleTodoInput(c, owner, cleaned);
    return true;
  }
  if (!lifeEnabled(c)) return false;

  if (action === "expense") {
    await handleExpenseInput(c, owner, cleaned, {
      fileId: opts?.fileId ?? null,
      fromPhoto: Boolean(opts?.hasImage),
    });
    return true;
  }
  if (action === "transfer") {
    await handleTransferInput(c, owner, cleaned);
    return true;
  }
  if (action === "wallet") {
    await handleWalletInput(c, owner, cleaned);
    return true;
  }
  if (action === "stats") {
    await handleStatsInput(c, owner, cleaned);
    return true;
  }
  return false;
}
