import { aiCommandReply } from "./ai/chat";
import { aiParseNote, aiParseTodo, heuristicParseNote } from "./ai/parse";
import { aiRouteIntent } from "./ai/router";
import { Ctx, getS, tzOffset } from "./config";
import { createNote, NoteColor, NoteKind } from "./notes";
import { fmtLocal, looksTimey, parseWhen } from "./timeutil";
import { createTodo } from "./todos";
import { now } from "./utils";

export type NaturalOutcome = { kind: "reply"; text: string };

async function confirmTodo(
  c: Ctx,
  t: { id: number; title: string; due_ts: number | null; repeat: string },
): Promise<string> {
  const off = tzOffset(c);
  const whenTxt = t.due_ts ? fmtLocal(t.due_ts, off) : "";
  const repTxt = t.repeat !== "none" ? " (lặp lại)" : "";
  const fallback =
    `Đã thêm lời nhắc #${t.id}: ${t.title}\n` +
    (t.due_ts ? `Nhắc lúc ${whenTxt}${t.repeat !== "none" ? " · lặp lại" : ""}` : "Chưa hẹn giờ (thêm giờ như 'mai 9h' để được nhắc)");
  return aiCommandReply(
    c,
    t.due_ts
      ? `Đã lưu thật vào hệ thống lời nhắc #${t.id}: "${t.title}", hẹn nhắc lúc ${whenTxt}${repTxt}. Hãy xác nhận thật tự nhiên, ngắn gọn, nêu chính xác #${t.id}, tên việc và giờ nhắc.`
      : `Đã lưu thật vào hệ thống lời nhắc #${t.id}: "${t.title}", nhưng chưa có giờ nhắc. Hãy xác nhận tự nhiên, nêu chính xác #${t.id} và tên việc, nhắc nhẹ có thể thêm thời gian như "mai 9h" nếu muốn được nhắc.`,
    fallback,
  );
}

async function confirmNote(
  c: Ctx,
  n: { id: number; title: string; kind: NoteKind; pinned: number },
  fileCount: number,
): Promise<string> {
  const filesTxt = fileCount ? ` (${fileCount} tệp)` : "";
  const kindTxt = n.kind === "checklist" ? " [danh sách kiểm]" : "";
  const pinTxt = n.pinned ? " · đã ghim" : "";
  const fallback = `Đã lưu ghi chú #${n.id}${kindTxt}: ${n.title}${filesTxt}${pinTxt}`;
  return aiCommandReply(
    c,
    `Đã lưu thật vào hệ thống ghi chú #${n.id}${kindTxt} với tiêu đề "${n.title}"${filesTxt}${pinTxt}. Hãy xác nhận tự nhiên, ngắn gọn và giữ đúng số #${n.id} cùng tiêu đề.`,
    fallback,
  );
}

/** Shared logic for creating a todo/reminder from raw command/regex text. */
export async function createTodoFromText(c: Ctx, raw: string, fileIds: number[] = []): Promise<string> {
  let text = raw.trim();
  const off = tzOffset(c);
  let repeat = "none";
  const rep = text.match(/\s*(hằng ngày|hàng ngày|mỗi ngày|mỗi tuần|hằng tuần|hàng tuần|thứ 2\s*-\s*(?:thứ\s*)?6)\s*/i);
  if (rep) {
    text = text.replace(rep[0], " ").trim();
    repeat = /ngày/i.test(rep[1]) ? "daily" : /tuần/i.test(rep[1]) ? "weekly" : "weekdays";
  }
  let { title, when } = parseWhen(text, now(), off);
  if (when === null && looksTimey(text)) {
    try {
      const r = await aiParseTodo(c, text);
      if (r) { title = r.title; when = r.when; }
    } catch (e) { console.error("parse", e); }
  }
  if (!title) title = text;
  if (repeat === "weekly") {
    const d = new Date(((when ?? now()) + off * 3600) * 1000).getUTCDay();
    repeat = `weekly:${1 << ((d + 6) % 7)}`;
  }
  const t = await createTodo(c, { title, due_ts: when, repeat }, fileIds);
  return confirmTodo(c, t);
}

/** Shared logic for creating a note/checklist from raw command/regex text. */
export async function createNoteFromText(c: Ctx, raw: string, fileIds: number[] = []): Promise<string> {
  const parsed = raw.includes("|") ? heuristicParseNote(raw) : await aiParseNote(c, raw);
  const n = await createNote(c, parsed.title, parsed.body, fileIds, {
    kind: parsed.kind,
    color: parsed.color,
    pinned: parsed.pinned,
  });
  return confirmNote(c, n, fileIds.length);
}

// Fallback regex matchers when AI Intent Router is disabled or errors out.
const TODO_PREFIX_RE =
  /^(?:(?:giúp|nhờ|hãy|làm ơn|nhớ)\s+(?:mình|tôi|tao|anh|chị|em|nhé|nha)?\s*)?(?:nhắc(?:\s+(?:mình|tôi|tao|anh|chị|em|bạn|nhở|việc|lịch))?|tạo\s+(?:nhắc\s*việc|lời\s*nhắc|lịch\s*nhắc|việc(?:\s*cần\s*làm)?|todo)|thêm\s+(?:nhắc\s*việc|lời\s*nhắc|việc(?:\s*cần\s*làm)?|todo)|đặt\s+(?:lời\s*nhắc|nhắc\s*nhở|lịch\s*nhắc)|hẹn\s*nhắc|remind(?:\s+me)?)(?:\s+(?:giúp|cho)?\s*(?:mình|tôi|tao|anh|chị|em))?(?:\s+(?:là|rằng|với|nhé|nha|to))?[:,\s]+([\s\S]+)$/i;

const TODO_MID_RE =
  /^([\s\S]+?)\s+(?:nhớ\s+)?nhắc\s+(?:mình|tôi|tao|anh|chị|em|nhé|nha)(?:\s+(?:là|với|nhé|nha))?[:,\s]+([\s\S]+)$/i;

const NOTE_PREFIX_RE =
  /^(?:(?:giúp|nhờ|hãy|làm ơn)\s+(?:mình|tôi|tao|anh|chị|em)?\s*)?(?:ghi\s*chú|lưu\s*ghi\s*chú|note\s*lại|ghi\s*lại|tạo\s*ghi\s*chú|tạo\s*checklist|tạo\s*danh\s*sách)(?:\s+(?:giúp|cho)?\s*(?:mình|tôi|tao|anh|chị|em))?(?:\s+(?:là|nhé|nha))?[:,\s]+([\s\S]+)$/i;

/**
 * Unified entry point for both Web Chat and Telegram:
 * 1. Handles explicit /todo, /note slash commands (in Web Chat).
 * 2. Runs the high-capability AI Intent Router (1 pass) when `ai_router` is enabled.
 * 3. Falls back to regex heuristics if the router is disabled or fails.
 */
export async function tryHandleNaturalNoteOrTodo(
  c: Ctx,
  rawText: string,
  fileIds: number[] = [],
  opts: { allowSlash?: boolean } = {},
): Promise<NaturalOutcome | null> {
  const text = rawText.trim();
  if (!text) return null;

  if (opts.allowSlash) {
    const slashTodo = text.match(/^\/todo(?:@\w+)?\s+([\s\S]+)$/i);
    if (slashTodo && slashTodo[1].trim()) return { kind: "reply", text: await createTodoFromText(c, slashTodo[1].trim(), fileIds) };
    const slashNote = text.match(/^\/note(?:@\w+)?\s+([\s\S]+)$/i);
    if (slashNote && slashNote[1].trim()) return { kind: "reply", text: await createNoteFromText(c, slashNote[1].trim(), fileIds) };
  }

  // Primary path: single-pass AI Intent Router using the main chat model.
  if (getS(c, "ai_enabled") === "1" && getS(c, "ai_router") === "1") {
    const decision = await aiRouteIntent(c, text);
    if (decision) {
      if (decision.intent === "create_todo") {
        const d = decision.todo;
        const t = await createTodo(c, {
          title: d.title,
          due_ts: d.when,
          repeat: d.repeat,
          all_day: d.all_day,
          color: d.color as NoteColor,
          pinned: d.pinned,
        }, fileIds);
        return { kind: "reply", text: await confirmTodo(c, t) };
      }
      if (decision.intent === "create_note") {
        const d = decision.note;
        const n = await createNote(c, d.title, d.body, fileIds, {
          kind: d.kind,
          color: d.color,
          pinned: d.pinned,
        });
        return { kind: "reply", text: await confirmNote(c, n, fileIds.length) };
      }
      // Safety net: explicit relative-time callouts like "10s nữa gọi tôi" or "5p nữa nhắn mình"
      if (/^\d+\s*(?:giây|giay|sec|s|phút|phut|ph|p|giờ|gio|tiếng|tieng|h|g)\s+(?:nữa|nua|sau)\s+\S+/i.test(text)) {
        return { kind: "reply", text: await createTodoFromText(c, text, fileIds) };
      }
      // AI explicitly classified as normal chat.
      return null;
    }
  }

  // Fallback path when AI Router is off or unavailable.
  if (/\?$/.test(text) && /^(?:xem|cho|có|đâu|những|mấy)\b/i.test(text)) return null;

  const todoPrefix = text.match(TODO_PREFIX_RE);
  if (todoPrefix && todoPrefix[1].trim().length >= 2) {
    const payload = todoPrefix[1].trim();
    if (!/^(?:xem|lại\s+xem|có\s+những|danh\s+sách)/i.test(payload)) {
      return { kind: "reply", text: await createTodoFromText(c, payload, fileIds) };
    }
  }

  const todoMid = text.match(TODO_MID_RE);
  if (todoMid && looksTimey(todoMid[1]) && todoMid[2].trim().length >= 2) {
    return { kind: "reply", text: await createTodoFromText(c, `${todoMid[2].trim()} ${todoMid[1].trim()}`, fileIds) };
  }

  // Direct relative time callouts like "10s nữa gọi tôi", "5p nữa nhắn mình", "30 phút nữa báo nhé"
  if (/^\d+\s*(?:giây|giay|sec|s|phút|phut|ph|p|giờ|gio|tiếng|tieng|h|g)\s+(?:nữa|nua|sau)\s+\S+/i.test(text)) {
    return { kind: "reply", text: await createTodoFromText(c, text, fileIds) };
  }

  const notePrefix = text.match(NOTE_PREFIX_RE);
  if (notePrefix && notePrefix[1].trim().length >= 2) {
    const payload = notePrefix[1].trim();
    if (!/^(?:của\s+mình|đâu|gồm|những\s+gì)/i.test(payload)) {
      return { kind: "reply", text: await createNoteFromText(c, payload, fileIds) };
    }
  }

  return null;
}
