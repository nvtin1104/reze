import { Ctx, getS, tzOffset } from "../config";
import { normColor, normKind, NoteColor, NoteKind } from "../notes";
import { fmtLocalFull, parseLocalFull } from "../timeutil";
import { now } from "../utils";
import { modelFor } from "./models";

/** Fallback when the regex parser finds no time: let a small model extract {title, when}. */
export async function aiParseTodo(c: Ctx, text: string): Promise<{ title: string; when: number | null } | null> {
  const off = tzOffset(c);
  const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
    messages: [
      {
        role: "system",
        content:
          `Bây giờ là ${fmtLocalFull(now(), off)} (giờ địa phương). Tách việc cần làm khỏi thời gian. ` +
          `Chỉ trả về JSON: {"title":"...","when":"YYYY-MM-DD HH:MM" hoặc null}. Không giải thích.`,
      },
      { role: "user", content: text },
    ],
    max_tokens: 80,
  } as any)) as { response?: string };
  const m = (out.response ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { title?: string; when?: string | null };
    const when = j.when ? parseLocalFull(j.when, off) : null;
    if (!j.title) return null;
    return { title: String(j.title).trim(), when: when && when > now() ? when : null };
  } catch {
    return null;
  }
}

export type ParsedNote = {
  title: string;
  body: string;
  kind: NoteKind;
  color: NoteColor;
  pinned: boolean;
};

/** Local zero-cost heuristic fallback for note formatting (detects checklist lines and pin intent). */
export function heuristicParseNote(raw: string): ParsedNote {
  const pinned = /\b(ghim|quan trọng|pin)\b/i.test(raw);
  let title = "";
  let body = raw.trim();
  const bar = body.indexOf("|");
  if (bar >= 0) {
    title = body.slice(0, bar).trim();
    body = body.slice(bar + 1).trim();
  } else if (body.includes("\n")) {
    const lines = body.split("\n");
    title = lines[0].trim();
    body = lines.slice(1).join("\n").trim();
  }
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  const looksChecklist =
    lines.length >= 2 && lines.every((l) => /^(-|\*|•|\[\s?[xX]?\])\s+/.test(l));
  if (looksChecklist) {
    body = lines
      .map((l) => {
        const m = l.match(/^(?:-\s*)?\[([ xX])\]\s*(.*)$/);
        if (m) return `- [${m[1].toLowerCase() === "x" ? "x" : " "}] ${m[2].trim()}`;
        return `- [ ] ${l.replace(/^[-*•]\s+/, "").trim()}`;
      })
      .join("\n");
  }
  return {
    title: title || (looksChecklist ? "Danh sách" : ""),
    body,
    kind: looksChecklist ? "checklist" : "text",
    color: pinned ? "yellow" : "",
    pinned,
  };
}

/** Use the parse model to structure raw note text into title, body, kind (text|checklist), color, and pinned. */
export async function aiParseNote(c: Ctx, raw: string): Promise<ParsedNote> {
  const base = heuristicParseNote(raw);
  if (getS(c, "ai_enabled") !== "1" || !raw.trim()) return base;
  try {
    const out = (await c.env.AI.run(modelFor(c, "parse") as any, {
      messages: [
        {
          role: "system",
          content:
            "Bạn phân loại và chuẩn hóa ghi chú cá nhân giống Google Keep. " +
            "Nếu nội dung là danh sách đồ cần mua, danh sách phim/sách, các bước cần làm hoặc nhiều mục liệt kê -> chọn kind=\"checklist\" và mỗi mục là 1 phần tử trong mảng items. " +
            "Nếu là đoạn văn/ý tưởng/ghi chép thường -> chọn kind=\"text\" và điền body giữ nguyên ý người dùng (không bịa thêm). " +
            "Chọn color phù hợp trong: \"ivory\" (thường), \"mint\" (học tập/công việc), \"yellow\" (ý tưởng/quan trọng), \"sage\" (danh sách/kế hoạch), \"peach\" (cá nhân/mua sắm). " +
            "pinned=true nếu người dùng nhấn mạnh quan trọng/cần ghim. " +
            "Chỉ trả về JSON hợp lệ: {\"title\":\"...\",\"kind\":\"text\"|\"checklist\",\"body\":\"...\",\"items\":[\"...\"],\"color\":\"...\",\"pinned\":false}.",
        },
        { role: "user", content: raw.slice(0, 2000) },
      ],
      max_tokens: 320,
    } as any)) as { response?: string };
    const m = (out.response ?? "").match(/\{[\s\S]*\}/);
    if (!m) return base;
    const j = JSON.parse(m[0]) as {
      title?: string;
      kind?: string;
      body?: string;
      items?: string[];
      color?: string;
      pinned?: boolean;
    };
    const kind = normKind(j.kind);
    let body = String(j.body ?? "").trim();
    if (kind === "checklist" && Array.isArray(j.items) && j.items.length) {
      body = j.items
        .map((it) => String(it).trim())
        .filter(Boolean)
        .map((it) => (/^-\s*\[[ xX]\]\s/.test(it) ? it : `- [ ] ${it.replace(/^[-*•]\s+/, "")}`))
        .join("\n");
    }
    if (!body && !j.title) return base;
    return {
      title: String(j.title ?? base.title).trim(),
      body: body || base.body,
      kind,
      color: normColor(j.color),
      pinned: Boolean(j.pinned || base.pinned),
    };
  } catch (e) {
    console.error("aiParseNote", e);
    return base;
  }
}

export type NoteAiAction = "organize" | "checklist" | "summarize";

/** Process an existing note draft from the Web UI (organize, convert to checklist, or summarize). */
export async function aiProcessNote(
  c: Ctx,
  input: { title: string; body: string; kind?: string; action: NoteAiAction },
): Promise<{ title: string; body: string; kind: NoteKind }> {
  const curKind = normKind(input.kind);
  const src = [input.title.trim(), input.body.trim()].filter(Boolean).join("\n\n");
  if (!src) throw new Error("Ghi chú đang trống");

  const instruction =
    input.action === "checklist"
      ? "Chuyển nội dung ghi chú thành danh sách checklist ngắn gọn, rõ ràng từng mục. Trả về JSON: {\"title\":\"...\",\"kind\":\"checklist\",\"items\":[\"mục 1\",\"mục 2\"]}. Giữ nguyên ngôn ngữ gốc, không bịa thêm."
      : input.action === "summarize"
      ? "Tóm tắt ghi chú thật súc tích bằng các gạch đầu dòng ngắn, giữ lại các thông tin quan trọng (số liệu, tên, ngày giờ). Trả về JSON: {\"title\":\"...\",\"kind\":\"text\",\"body\":\"...\"}. Giữ nguyên ngôn ngữ gốc."
      : "Sắp xếp và làm gọn ghi chú cho dễ đọc, đặt tiêu đề ngắn gọn nếu thiếu. Nếu là danh sách các mục thì chọn kind=\"checklist\" + items, ngược lại chọn kind=\"text\" + body. Không bỏ sót ý quan trọng, không bịa thêm. Trả về JSON: {\"title\":\"...\",\"kind\":\"text\"|\"checklist\",\"body\":\"...\",\"items\":[]}.";

  const out = (await c.env.AI.run(modelFor(c, "chat") as any, {
    messages: [
      { role: "system", content: instruction + " Chỉ trả về JSON, không giải thích." },
      { role: "user", content: src.slice(0, 4000) },
    ],
    max_tokens: 450,
  } as any)) as { response?: string };

  const m = (out.response ?? "").match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI không trả về kết quả hợp lệ, thử lại nhé.");
  const j = JSON.parse(m[0]) as { title?: string; kind?: string; body?: string; items?: string[] };
  const kind: NoteKind = input.action === "checklist" ? "checklist" : input.action === "summarize" ? "text" : normKind(j.kind ?? curKind);
  let body = String(j.body ?? "").trim();
  if (kind === "checklist" && Array.isArray(j.items) && j.items.length) {
    body = j.items
      .map((it) => String(it).trim())
      .filter(Boolean)
      .map((it) => (/^-\s*\[[ xX]\]\s/.test(it) ? it : `- [ ] ${it.replace(/^[-*•]\s+/, "")}`))
      .join("\n");
  }
  return {
    title: String(j.title ?? input.title).trim() || input.title,
    body: body || input.body,
    kind,
  };
}
