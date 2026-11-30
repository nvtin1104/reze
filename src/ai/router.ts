import { Ctx, getS, tzOffset } from "../config";
import { normColor, normKind, NoteColor, NoteKind } from "../notes";
import { fmtLocalFull, parseLocalFull, parseWhen } from "../timeutil";
import { now } from "../utils";
import { modelFor } from "./models";

export type RoutedTodo = {
  title: string;
  when: number | null;
  repeat: string;
  all_day: boolean;
  color: NoteColor;
  pinned: boolean;
};

export type RoutedNote = {
  title: string;
  kind: NoteKind;
  body: string;
  color: NoteColor;
  pinned: boolean;
};

export type RouteDecision =
  | { intent: "chat"; confidence: number }
  | { intent: "create_todo"; confidence: number; todo: RoutedTodo }
  | { intent: "create_note"; confidence: number; note: RoutedNote };

const MIN_CONFIDENCE = 0.65;

/** Fast-path pre-filter: skip the LLM intent router completely for plain chat with no reminder/note/time cues. */
const ROUTER_SIGNAL_RE =
  /(nhắc|nhớ\s+(?:gọi|nhắn|báo|mua|làm|nộp|đi|uống|họp|gửi|trả|đóng)|đừng\s+(?:để\s+)?quên|hẹn|báo\s+(?:lại|em|anh|mình|tôi)|gọi\s+(?:lại|tôi|mình|anh)|đếm\s+ngược|ghi\s*(?:chú|lại|giúp|vào)|note\b|lưu\s*(?:lại|ý|giúp|thông|mật|pass|link|vào)|todo\b|danh\s*sách|checklist|cần\s+mua|cần\s+làm|mấy\s+món|\d+\s*(?:s|giây|p|phút|h|giờ|tiếng)\s*nữa|lúc\s+\d{1,2}\s*(?:h|:|giờ)|sáng\s+mai|chiều\s+mai|tối\s+mai|ngày\s+mai|thứ\s*[2-7]|chủ\s+nhật|cuối\s+tuần|hằng\s+ngày|mỗi\s+ngày)/i;

/**
 * Single-pass AI Intent Router using the fast parse model (with a 0ms regex fast-path for plain chat).
 * Reads recent conversation context + the newest user message, classifies intent
 * (create_todo | create_note | chat), and extracts structured fields in one call.
 */
export async function aiRouteIntent(c: Ctx, text: string): Promise<RouteDecision | null> {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/ooc")) return { intent: "chat", confidence: 1 };
  if (!ROUTER_SIGNAL_RE.test(trimmed)) return { intent: "chat", confidence: 1 };

  const off = tzOffset(c);
  const nowSec = now();
  const nowStr = fmtLocalFull(nowSec, off);

  // Pull up to 3 previous messages for short-term context (e.g. "lưu cái đó lại giúp mình").
  let contextLines = "";
  try {
    const { results } = await c.env.DB.prepare(
      "SELECT dir, text FROM messages WHERE src<>'system' AND text<>'' ORDER BY id DESC LIMIT 4",
    ).all<{ dir: string; text: string }>();
    // The newest row is usually `text` itself; keep up to 3 earlier turns.
    const prev = results.filter((r, idx) => !(idx === 0 && r.dir === "in" && r.text.trim() === trimmed)).slice(0, 3).reverse();
    if (prev.length) {
      contextLines = prev
        .map((r) => `${r.dir === "in" ? "Người dùng" : "Trợ lý"}: ${r.text.slice(0, 220)}`)
        .join("\n");
    }
  } catch {}

  const sys = [
    `Bây giờ là ${nowStr} (giờ địa phương UTC${off >= 0 ? "+" : ""}${off}).`,
    "Bạn là bộ phân tích ý định (Intent Router) cho trợ lý cá nhân Reze. Đọc tin nhắn mới nhất của người dùng (kèm ngữ cảnh gần đây nếu cần) và quyết định 1 trong 3 intent:",
    '1. "create_todo": Người dùng muốn tạo lời nhắc, hẹn giờ, đếm ngược, hoặc nhờ bot gọi/nhắn/báo lại sau một khoảng thời gian (vd: "10s nữa gọi tôi", "5p nữa nhắn mình", "tí 5h chiều nhớ gọi anh Nam kẻo quên", "mai sáng mình phải nộp báo cáo nhắc nhé", "tạo nhắc việc uống thuốc 30p nữa", "đừng để quên họp thứ 2 9h").',
    '2. "create_note": Người dùng muốn lưu ghi chú, lưu thông tin, hoặc tạo danh sách kiểm/checklist (vd: "ghi lại giúp mấy món cần mua: trứng, sữa, bánh mì", "lưu ý tưởng này lại...", "note lại mật khẩu wifi là...", "tạo danh sách phim cần xem...").',
    '3. "chat": Mọi cuộc trò chuyện bình thường, hỏi đáp, tâm sự, than thở (vd: "hôm nay nhiều việc quá", "mình mệt ghê"), hoặc hỏi xem lại việc/ghi chú cũ ("hôm nay có việc gì không?").',
    "",
    "QUY TẮC QUAN TRỌNG:",
    '- Chỉ chọn "create_todo" hoặc "create_note" khi người dùng THỰC SỰ có ý định lưu/nhắc/hẹn giờ. Nếu phân vân, chọn "chat".',
    '- Với "create_todo": nếu là thời gian tương đối ("10s nữa", "5p nữa", "2 tiếng nữa") hãy điền delay_seconds (số giây, vd 10, 300, 7200) và để when=null; nếu là mốc giờ cụ thể ("mai 9h", "14:30") hãy điền when theo "YYYY-MM-DD HH:MM" và delay_seconds=null. repeat: "none" | "daily" | "weekdays" | "weekly".',
    '- Với "create_note": nếu là danh sách nhiều mục cần mua/làm/xem -> kind="checklist" và điền mảng items; nếu là ghi chép thường -> kind="text" và điền body giữ nguyên ý người dùng. color trong: "ivory" | "mint" | "yellow" | "sage" | "peach". pinned=true nếu người dùng nhấn mạnh quan trọng/ghim.',
    "- Chỉ trả về DUY NHẤT 1 JSON hợp lệ, không markdown, không giải thích thêm:",
    '{"intent":"chat","confidence":0.9,"todo":{"title":"","delay_seconds":null,"when":null,"repeat":"none","all_day":false,"color":"ivory","pinned":false},"note":{"title":"","kind":"text","body":"","items":[],"color":"ivory","pinned":false}}',
  ].join("\n");

  const userPrompt = contextLines
    ? `NGỮ CẢNH GẦN ĐÂY:\n${contextLines}\n\nTIN NHẮN MỚI NHẤT CẦN PHÂN TÍCH:\n${trimmed.slice(0, 2000)}`
    : trimmed.slice(0, 2000);

  try {
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        { role: "system", content: sys },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.1,
      max_tokens: 320,
    } as any)) as { response?: string | Record<string, any> };

    let j: any = null;
    if (out.response && typeof out.response === "object") {
      j = out.response;
    } else {
      const m = String(out.response ?? "").match(/\{[\s\S]*\}/);
      if (!m) return null;
      j = JSON.parse(m[0]);
    }
    const conf = Number(j.confidence ?? 0);
    if (!Number.isFinite(conf) || conf < MIN_CONFIDENCE) return { intent: "chat", confidence: conf || 0 };

    if (j.intent === "create_todo" && j.todo) {
      const title = String(j.todo.title ?? "").trim();
      if (!title) return { intent: "chat", confidence: 0 };
      const delay = Number(j.todo.delay_seconds);
      let when: number | null =
        Number.isFinite(delay) && delay > 0
          ? nowSec + Math.round(delay)
          : j.todo.when
          ? parseLocalFull(String(j.todo.when), off)
          : null;
      // Backup relative time parser if model returned null or past timestamp.
      if (!when || when <= nowSec - 10) {
        const pw = parseWhen(trimmed, nowSec, off);
        if (pw.when && pw.when > nowSec - 10) when = pw.when;
      }
      let repeat = String(j.todo.repeat ?? "none");
      if (repeat === "weekly") {
        const d = new Date(((when ?? nowSec) + off * 3600) * 1000).getUTCDay();
        repeat = `weekly:${1 << ((d + 6) % 7)}`;
      } else if (!["none", "daily", "weekdays"].includes(repeat)) {
        repeat = "none";
      }
      return {
        intent: "create_todo",
        confidence: conf,
        todo: {
          title,
          when: when && when > nowSec - 60 ? when : null,
          repeat,
          all_day: Boolean(j.todo.all_day),
          color: normColor(j.todo.color),
          pinned: Boolean(j.todo.pinned),
        },
      };
    }

    if (j.intent === "create_note" && j.note) {
      const kind: NoteKind = normKind(j.note.kind);
      let body = String(j.note.body ?? "").trim();
      if (kind === "checklist" && Array.isArray(j.note.items) && j.note.items.length) {
        body = j.note.items
          .map((it: unknown) => String(it).trim())
          .filter(Boolean)
          .map((it: string) => (/^-\s*\[[ xX]\]\s/.test(it) ? it : `- [ ] ${it.replace(/^[-*•]\s+/, "")}`))
          .join("\n");
      }
      const title = String(j.note.title ?? "").trim();
      if (!title && !body) return { intent: "chat", confidence: 0 };
      return {
        intent: "create_note",
        confidence: conf,
        note: {
          title,
          kind,
          body,
          color: normColor(j.note.color),
          pinned: Boolean(j.note.pinned),
        },
      };
    }

    return { intent: "chat", confidence: conf };
  } catch (e) {
    console.error("aiRouteIntent", e);
    return null;
  }
}
