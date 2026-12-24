/** Text of a Workers AI answer. When the model writes valid JSON, `response` arrives already parsed. */
export function aiText(out: unknown): string {
  const r = (out as { response?: unknown } | null)?.response ?? "";
  return (typeof r === "string" ? r : JSON.stringify(r)).trim();
}

/** The JSON object in a Workers AI answer (parsed already, bare, or wrapped in prose / a code fence), or null. */
export function aiJson<T extends object>(out: unknown): T | null {
  const m = aiText(out).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}
