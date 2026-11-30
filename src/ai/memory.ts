import { Ctx, getS, setS } from "../config";
import { now } from "../utils";
import { modelFor } from "./models";
import { cos, decodeVec, embed, encodeVec, topK } from "./rag";
import { deleteVectors, hasVectorize, queryVectors, upsertVectors, vecId } from "./vectorize";

// Long-term memory: short facts about the user, embedded so the relevant ones are recalled per message.

export type Memory = { id: number; text: string; src: string; ts: number };

const MAX_MEMORIES = 300;
const DUP_SCORE = 0.88;
const MAX_FACT_CHARS = 200;
const RECALL_ALL = 25;
const memVecCache = new Map<number, Float32Array>();

/** Messages that are bot commands, not conversation (kept out of AI history and memory). */
/** Legacy slash traffic kept out of AI history/memory (commands themselves are no longer handled). */
export const COMMAND_RE = /^\/(start|help|note|todo|checknote|checktodo|copy|coppy|clip|remember|memory|forget|spend|expense|wallet|transfer|topup|stats|chi|vi|nap|thongke|logout)\b/i;

export async function listMemories(c: Ctx): Promise<Memory[]> {
  const { results } = await c.env.DB.prepare("SELECT id,text,src,ts FROM memories ORDER BY ts DESC").all<Memory>();
  return results;
}

export async function deleteMemory(c: Ctx, id: number): Promise<boolean> {
  const r = await c.env.DB.prepare("DELETE FROM memories WHERE id=?").bind(id).run();
  memVecCache.delete(id);
  await deleteVectors(c, [vecId("memory", String(id), 0)]).catch(() => {});
  return Boolean(r.meta.changes);
}

/** Store facts; a fact close to an existing one replaces it instead of adding a duplicate. */
export async function addMemories(c: Ctx, facts: string[], src: "auto" | "manual"): Promise<Memory[]> {
  const clean = [...new Set(facts.map((f) => f.trim().slice(0, MAX_FACT_CHARS)).filter((f) => f.length >= 4))];
  if (!clean.length) return [];
  const vecs = await embed(c, clean);
  const { results: old } = await c.env.DB.prepare("SELECT id,vec FROM memories").all<{ id: number; vec: string }>();
  const oldVecs = old.map((o) => ({ id: o.id, v: decodeVec(o.vec) }));
  const out: Memory[] = [];
  const ts = now();
  for (let i = 0; i < clean.length && i < vecs.length; i++) {
    const dup = oldVecs.find((o) => cos(o.v, vecs[i]) >= DUP_SCORE);
    if (dup) {
      // Manual facts are never downgraded to auto.
      await c.env.DB.prepare("UPDATE memories SET text=?,vec=?,ts=?,src=CASE WHEN src='manual' THEN 'manual' ELSE ? END WHERE id=?")
        .bind(clean[i], encodeVec(vecs[i]), ts, src, dup.id).run();
      out.push({ id: dup.id, text: clean[i], src, ts });
      await upsertVectors(c, [{
        id: vecId("memory", String(dup.id), 0),
        values: vecs[i],
        metadata: { kind: "memory", ref: String(dup.id), text: clean[i], chunk: 0 },
      }]).catch(() => {});
    } else {
      const r = await c.env.DB.prepare("INSERT INTO memories(text,vec,src,ts) VALUES(?,?,?,?)")
        .bind(clean[i], encodeVec(vecs[i]), src, ts).run();
      const id = r.meta.last_row_id as number;
      oldVecs.push({ id, v: vecs[i] });
      out.push({ id, text: clean[i], src, ts });
      await upsertVectors(c, [{
        id: vecId("memory", String(id), 0),
        values: vecs[i],
        metadata: { kind: "memory", ref: String(id), text: clean[i], chunk: 0 },
      }]).catch(() => {});
    }
  }
  await c.env.DB.prepare(
    `DELETE FROM memories WHERE src='auto' AND id NOT IN (SELECT id FROM memories ORDER BY src='manual' DESC, ts DESC LIMIT ?)`,
  ).bind(MAX_MEMORIES).run();
  memVecCache.clear();
  return out;
}

/** Relevant memories for this message, plus the newest manual ones (cached vectors in isolate RAM). */
export async function recallMemories(c: Ctx, q: Float32Array | null): Promise<string[]> {
  const { results } = await c.env.DB.prepare("SELECT id,text,src,ts FROM memories ORDER BY ts DESC").all<Memory>();
  if (!results.length) return [];
  // A few short facts are cheap and similarity is noisy for them: send them all without touching the heavy `vec` column.
  if (results.length <= RECALL_ALL || !q) return results.slice(0, RECALL_ALL).map((r) => r.text);

  if (hasVectorize(c)) {
    const hits = await queryVectors(c, q, { topK: 12, kind: "memory" });
    const texts = hits.filter((h) => h.score >= 0.28).map((h) => h.metadata.text).filter(Boolean);
    if (texts.length) {
      const ids = new Set(hits.map((h) => Number(h.metadata.ref)));
      const pinned = results.filter((r) => r.src === "manual" && !ids.has(r.id)).slice(0, 3);
      return [...pinned.map((p) => p.text), ...texts];
    }
  }

  const missing = results.map((r) => r.id).filter((id) => !memVecCache.has(id));
  for (let i = 0; i < missing.length; i += 90) {
    const part = missing.slice(i, i + 90);
    const { results: vrows } = await c.env.DB.prepare(`SELECT id,vec FROM memories WHERE id IN (${part.map(() => "?").join(",")})`)
      .bind(...part).all<{ id: number; vec: string }>();
    for (const r of vrows) {
      if (memVecCache.size >= MAX_MEMORIES * 2) memVecCache.clear();
      memVecCache.set(r.id, decodeVec(r.vec));
    }
  }
  const withVec = results.filter((r) => memVecCache.has(r.id)).map((r) => ({ ...r, vec: memVecCache.get(r.id)! }));
  const hits = topK(withVec, q, 12, 0.28);
  const ids = new Set(hits.map((h) => h.id));
  const pinned = results.filter((r) => r.src === "manual" && !ids.has(r.id)).slice(0, 3);
  return [...pinned.map((p) => p.text), ...hits.map((h) => h.text)];
}

async function runSmall(c: Ctx, model: string, system: string, user: string, maxTokens: number): Promise<string> {
  const out = (await c.env.AI.run(model as any, {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    max_tokens: maxTokens,
  } as any)) as { response?: unknown };
  // Workers AI hands back already-parsed JSON when the model output is valid JSON.
  const r = out.response ?? "";
  return (typeof r === "string" ? r : JSON.stringify(r)).trim();
}

/** Ask the model for lasting facts in the user's last message. */
export async function extractMemories(c: Ctx, userText: string): Promise<string[]> {
  const t = userText.trim();
  if (t.length < 12 || COMMAND_RE.test(t) || t.startsWith("/ooc")) return [];
  const known = (await listMemories(c)).slice(0, 30).map((m) => `- ${m.text}`).join("\n");
  // The 3B parse model mangles Vietnamese diacritics, so facts use the chat model.
  const raw = await runSmall(
    c,
    modelFor(c, "chat"),
    "Bạn trích xuất trí nhớ dài hạn về NGƯỜI DÙNG từ tin nhắn của họ. Chỉ lấy sự thật bền vững, hữu ích lâu dài: " +
      "tên, tuổi, nghề, nơi sống, người thân, thú cưng, sở thích, món thích/ghét, mục tiêu, thói quen, sức khỏe, lịch cố định. " +
      "KHÔNG lấy câu hỏi, cảm xúc nhất thời, yêu cầu tạm thời hay điều về trợ lý. Viết mỗi ý ngắn gọn ở ngôi thứ ba, tiếng Việt " +
      '(vd: "Người dùng làm lập trình viên"). Bỏ qua điều đã biết. Chỉ trả về JSON mảng chuỗi, không có gì thì trả [].' +
      (known ? `\n\nĐã biết:\n${known}` : ""),
    t.slice(0, 1200),
    200,
  );
  const m = raw.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

// ---------- rolling conversation summary ----------

const SUMMARY_BATCH = 20;

export const historySize = (c: Ctx) => Math.min(40, Math.max(4, Number(getS(c, "ai_history")) || 20));

/** Fold messages that slid out of the history window into `chat_summary` once enough pile up. */
export async function updateSummary(c: Ctx) {
  const upto = Number(c.s.summary_upto) || 0;
  const win = historySize(c);
  // Oldest id still inside the history window.
  const edge = await c.env.DB.prepare(
    "SELECT MIN(id) id FROM (SELECT id FROM messages WHERE src<>'system' AND text<>'' ORDER BY id DESC LIMIT ?)",
  ).bind(win).first<{ id: number | null }>();
  if (!edge?.id) return;
  const { results } = await c.env.DB.prepare(
    "SELECT id,dir,text FROM messages WHERE src<>'system' AND text<>'' AND id>? AND id<? ORDER BY id ASC LIMIT ?",
  ).bind(upto, edge.id, SUMMARY_BATCH * 2).all<{ id: number; dir: string; text: string }>();
  const rows = results.filter((r) => !COMMAND_RE.test(r.text));
  if (results.length < SUMMARY_BATCH) return;
  const old = getS(c, "chat_summary");
  const convo = rows.map((r) => `${r.dir === "in" ? "Người dùng" : "Trợ lý"}: ${r.text.slice(0, 400)}`).join("\n");
  const summary = await runSmall(
    c,
    modelFor(c, "chat"),
    "Tóm tắt hội thoại để trợ lý nhớ ngữ cảnh lâu dài. Gộp bản tóm tắt cũ với đoạn hội thoại mới thành MỘT đoạn tiếng Việt " +
      "tối đa 160 từ: chủ đề đang theo đuổi, ý đồ gần nhất của người dùng, việc đang làm/lo lắng, lời hứa/kế hoạch, cảm xúc chung. Không bịa, không chào hỏi.",
    (old ? `Tóm tắt cũ:\n${old}\n\n` : "") + `Hội thoại mới:\n${convo}`,
    300,
  );
  if (summary) await setS(c, "chat_summary", summary.slice(0, 2000));
  await setS(c, "summary_upto", String(results[results.length - 1].id));
}

export async function clearSummary(c: Ctx) {
  await setS(c, "chat_summary", "");
  const r = await c.env.DB.prepare("SELECT COALESCE(MAX(id),0) id FROM messages").first<{ id: number }>();
  await setS(c, "summary_upto", String(r?.id ?? 0));
}

/** Background work after a reply: learn facts from the user's message and keep the summary current. */
export async function afterReply(c: Ctx) {
  try {
    if (getS(c, "memory_auto") === "1") {
      const last = await c.env.DB.prepare("SELECT text FROM messages WHERE dir='in' AND text<>'' ORDER BY id DESC LIMIT 1")
        .first<{ text: string }>();
      const facts = last ? await extractMemories(c, last.text) : [];
      if (facts.length) await addMemories(c, facts, "auto");
    }
  } catch (e) {
    console.error("memory", e);
  }
  try {
    await updateSummary(c);
  } catch (e) {
    console.error("summary", e);
  }
}
