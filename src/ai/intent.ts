export type IntentTurn = { role: "user" | "assistant"; content: string };

/** Lightweight chat intent + retrieval hints (no extra LLM call). */
export type ChatIntent = {
  kind: "smalltalk" | "emotional" | "question" | "notes" | "finance" | "tech" | "persona";
  wantNotes: boolean;
  wantFinance: boolean;
  wantLore: boolean;
  /** Query string for embeddings / keyword hybrid search (may expand short follow-ups). */
  retrievalQuery: string;
  /** Short steering line appended to the newest user turn. */
  replyHint: string;
};

const FINANCE_RE =
  /(tiền|chi\s*tiêu|chi\s+bao|đã\s+chi|tiêu\s+bao|đã\s+tiêu|ví\b|ngân\s*sách|số\s*dư|tài\s*chính|lương|thu\s*nhập|nợ|hóa\s*đơn|chuyển\s*khoản|giá\s*bao|tốn\s*bao|bao\s*nhiêu\s*tiền|vnd|vnđ|momo|zalopay|nạp|rút\b|đối\s*soát|\d+\s*(?:k|tr|triệu|nghìn|ngàn|đ)\b)/i;

/** Imperative manage verbs — used by chat hints; actual mutations go through src/ai/actions.ts. */
export const MANAGE_HINT_RE =
  /(?:thêm|nạp|cộng|rút|chi\b|tiêu\b|chuyển|ghi\s*chú|nhắc|todo|nhớ\b|quên\b|xóa|xoá|sửa|cập\s*nhật)\b/i;

const NOTES_RE =
  /(ghi\s*chú|note\b|checklist|danh\s*sách|mật\s*khẩu|password|wifi|đã\s+lưu|từng\s+ghi|xem\s+lại|ở\s+đâu|là\s+gì\s+vậy|link\b|url\b)/i;

const TECH_RE =
  /(code|bug|error|lỗi|function|api|sql|react|typescript|javascript|python|css|html|deploy|git\b|server|database|regex|json|docker|cloudflare|worker)/i;

const PERSONA_RE =
  /(reze|quỷ\s*bom|bomb\s*devil|crossroads|liên\s*xô|chuột\s+thành\s+phố|hồ\s*bơi|choker|em\s+là\s+ai|ngoài\s+vai|\/ooc)/i;

const EMOTIONAL_RE =
  /(mệt|buồn|chán|stress|áp\s*lực|lo\s*(?:quá|lắng)|khóc|cô\s*đơn|nhớ\s+em|yêu\s+em|thương\s+em|giận|dỗi|sợ|hoảng|tuyệt\s*vọng|không\s+ổn|khó\s+chịu)/i;

const SMALLTALK_RE =
  /^(?:chào|hello|hi|hey|ê+|ơi+|yo+|hii+|helo+)(?:\s+(?:em|anh|reze))?[\s!~.]*$/i;

/** Pronouns / deixis that usually need earlier turns to make sense. */
const FOLLOWUP_RE =
  /^(?:còn|vậy|thế|thế\s+còn|còn\s+về|còn\s+cái|cái\s+(?:đó|này|kia)|chuyện\s+(?:đó|này)|nó|về\s+cái\s+đó|ý\s+em|ý\s+anh|tiếp\s+đi|rồi\s+sao|như\s+thế\s+nào|thế\s+nào|sao\s+vậy|đúng\s+không|ừ+|uh+|ok+|oke+|ừm+|hmm+)\b/i;

const QUESTION_RE = /(\?| gì| sao| thế\s+nào| như\s+nào| bao\s+nhiêu| khi\s+nào| ở\s+đâu| ai\s+| có\s+phải| giúp| giải\s*thích| làm\s+sao)/i;

function recentBlob(turns: IntentTurn[], n = 4): string {
  return turns
    .slice(-n - 1, -1)
    .map((t) => t.content.replace(/\n+/g, " ").trim())
    .filter(Boolean)
    .join(" | ")
    .slice(0, 700);
}

/** Expand short / deictic messages so RAG embeddings see the real topic. */
export function buildRetrievalQuery(turns: IntentTurn[], last: string): string {
  const t = last.trim();
  const prev = recentBlob(turns, 4);
  const needsContext =
    t.length < 48 ||
    FOLLOWUP_RE.test(t) ||
    /^(còn|vậy|thế|rồi|ok|ừ|uh|hmm)\b/i.test(t) ||
    (/\b(nó|đó|này|kia|vậy)\b/i.test(t) && t.length < 120);

  if (!needsContext || !prev) return t.slice(0, 500);
  return `Ngữ cảnh gần đây: ${prev}\nTin mới: ${t}`.slice(0, 500);
}

export function detectChatIntent(turns: IntentTurn[], lastRaw: string): ChatIntent {
  const last = lastRaw.replace(/^\/ooc\s*/i, "").trim();
  const ctx = `${recentBlob(turns, 3)}\n${last}`;
  const retrievalQuery = buildRetrievalQuery(turns, last);

  const finance = FINANCE_RE.test(last) || (FOLLOWUP_RE.test(last) && FINANCE_RE.test(ctx));
  const notes = NOTES_RE.test(last) || NOTES_RE.test(retrievalQuery);
  const tech = TECH_RE.test(last);
  const persona = PERSONA_RE.test(last);
  const emotional = EMOTIONAL_RE.test(last);
  const smalltalk = SMALLTALK_RE.test(last) || (last.length <= 18 && !QUESTION_RE.test(last) && !finance && !notes && !tech);
  const question = QUESTION_RE.test(last) || last.includes("?");

  let kind: ChatIntent["kind"] = "question";
  if (finance) kind = "finance";
  else if (notes) kind = "notes";
  else if (tech) kind = "tech";
  else if (persona) kind = "persona";
  else if (emotional) kind = "emotional";
  else if (smalltalk) kind = "smalltalk";
  else if (question) kind = "question";
  else kind = "smalltalk";

  // Skip noisy note retrieval on pure greetings/affection/finance unless explicitly about notes.
  const wantNotes =
    kind === "notes" ||
    kind === "question" ||
    kind === "tech" ||
    notes;
  const wantLore = kind === "persona" || kind === "emotional" || kind === "smalltalk" || (kind === "question" && !tech);

  return {
    kind,
    wantNotes,
    wantFinance: finance,
    wantLore,
    retrievalQuery,
    replyHint: hintFor(kind),
  };
}

function hintFor(kind: ChatIntent["kind"]): string {
  switch (kind) {
    case "emotional":
      return "Ưu tiên lắng nghe và vỗ về trước; đừng vội khuyên hay đổi chủ đề.";
    case "finance":
      return "Nếu đang hỏi số liệu: chỉ dùng số trong sổ, nói ngắn khi chưa có. Đừng bảo người dùng tự kiểm tra sổ cho một khoản vừa kể — ghi sổ do hệ thống action xử lý trước lượt chat này. Không bịa đã ghi khi không có kết quả thao tác.";
    case "notes":
      return "Người dùng đang hỏi thông tin cá nhân/đã lưu: ưu tiên ghi chú liên quan nếu có, không bịa đã lưu khi chưa có action.";
    case "tech":
      return "Trả lời kỹ thuật rõ ràng, đúng; mở/kết bằng giọng Reze ngắn, phần giữa mạch lạc.";
    case "persona":
      return "Trả lời đúng tính cách/bối cảnh Reze; nếu /ooc thì được nói ngoài vai ngắn gọn.";
    case "smalltalk":
      return "Trò chuyện tự nhiên, ấm áp, ngắn vừa đủ; đừng biến thành danh sách hay báo cáo.";
    default:
      return "Đọc kỹ ý câu hỏi (kể cả nếu tin nhắn ngắn/ám chỉ tin trước); trả lời đúng trọng tâm trước, rồi mới hỏi thêm nếu cần.";
  }
}
