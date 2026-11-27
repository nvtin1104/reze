export type CheckItem = { text: string; done: boolean };

const LINE_RE = /^-\s*\[([ xX])\]\s?(.*)$/;

/** Parse a Markdown checklist body (`- [ ] item` / `- [x] item`) into items. Plain lines become unchecked items. */
export function parseChecklist(body: string): CheckItem[] {
  if (!body.trim()) return [];
  return body.split("\n").map((raw) => {
    const m = raw.match(LINE_RE);
    if (m) return { done: m[1].toLowerCase() === "x", text: m[2] };
    return { done: false, text: raw };
  });
}

/** Serialize checklist items back into Markdown lines (desktop-sync and RAG friendly). */
export function serializeChecklist(items: CheckItem[]): string {
  return items
    .filter((it) => it.text.trim().length > 0)
    .map((it) => `- [${it.done ? "x" : " "}] ${it.text.trim()}`)
    .join("\n");
}

/** Convert checklist markdown back to plain text lines. */
export function checklistToText(body: string): string {
  return parseChecklist(body).map((it) => it.text).join("\n");
}

/** Convert plain text lines into checklist markdown. */
export function textToChecklist(body: string): string {
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.map((l) => `- [ ] ${l.replace(/^[-*•]\s+/, "")}`).join("\n");
}

/** Toggle a single checklist item by its index in parseChecklist(body). */
export function toggleChecklistAt(body: string, idx: number): string {
  const items = parseChecklist(body);
  if (idx < 0 || idx >= items.length) return body;
  items[idx] = { ...items[idx], done: !items[idx].done };
  return serializeChecklist(items);
}
