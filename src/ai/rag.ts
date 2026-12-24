import { Ctx, delS, getS, setS } from "../config";
import type { Persona } from "./personas";
import { modelFor } from "./models";
import { deleteByRef, deleteVectors, hasVectorize, queryVectors, upsertVectors, vecId } from "./vectorize";

// Tiny personal-scale RAG: note chunks + embeddings stored in D1, similarity computed in the Worker.
//
// Vectors are L2-normalised once (so similarity is a plain dot product) and stored as base64 Float32
// ("f32:…", ~5.5 KB for bge-m3) instead of JSON (~20 KB). Old JSON rows are still read.
// Chunk/lore vectors never change for a given row id (rows are replaced, not updated), so decoded
// vectors are kept in the isolate's memory and only missing ones are fetched from D1.

// ---------- vectors ----------

export function normalize(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const k = n ? 1 / Math.sqrt(n) : 0;
  for (let i = 0; i < v.length; i++) out[i] = v[i] * k;
  return out;
}

export function encodeVec(v: Float32Array): string {
  const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return "f32:" + btoa(s);
}

export function decodeVec(s: string): Float32Array {
  if (s.startsWith("f32:")) {
    const bin = atob(s.slice(4));
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return new Float32Array(b.buffer);
  }
  return normalize(JSON.parse(s) as number[]); // legacy JSON row
}

/** Cosine similarity of two normalised vectors; 0 when they come from different embedding models. */
export function cos(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d;
}

/** Embeddings, already normalised. Large inputs are sent in batches. */
export async function embed(c: Ctx, texts: string[]): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const r: any = await c.env.AI.run(modelFor(c, "embed") as any, { text: texts.slice(i, i + EMBED_BATCH) } as any);
    const arr = (r?.data ?? r?.response ?? []) as any[];
    for (const v of arr) {
      const raw = Array.isArray(v) ? v : v?.data;
      if (raw) out.push(normalize(raw));
    }
  }
  return out;
}
const EMBED_BATCH = 32;

/** Embed one search query (shared by notes, lore and memories so it is embedded once per reply). */
export async function embedQuery(c: Ctx, query: string): Promise<Float32Array | null> {
  // Prefer the "Tin mới:" tail when the chat layer expanded a short follow-up with context.
  const m = query.match(/Tin mới:\s*([\s\S]+)$/i);
  const focused = (m?.[1] ?? query).trim();
  const forEmbed = focused.length >= 8 && focused.length < query.length
    ? `${focused}\n${query}`.slice(0, 500)
    : query.slice(0, 500);
  const [q] = await embed(c, [forEmbed]);
  return q ?? null;
}

/** Score rows that carry `vec` against `q` and keep the best `k` above `min`. */
export function topK<T extends { vec: string | Float32Array }>(rows: T[], q: Float32Array, k: number, min: number): (Omit<T, "vec"> & { score: number })[] {
  return rows
    .map(({ vec, ...r }) => ({ ...r, score: cos(q, typeof vec === "string" ? decodeVec(vec) : vec) }))
    .filter((r) => r.score >= min)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// ---------- isolate cache ----------

const vecCache = new Map<string, Float32Array>();
const MAX_CACHED = 20000;

/** Vectors for `ids` of `table`, from memory when possible; the rest in a few D1 queries. */
async function vectorsFor(c: Ctx, table: "rag_chunks" | "lore_chunks" | "expense_chunks", ids: number[]): Promise<Map<number, Float32Array>> {
  const out = new Map<number, Float32Array>();
  const missing: number[] = [];
  for (const id of ids) {
    const v = vecCache.get(`${table}:${id}`);
    if (v) out.set(id, v); else missing.push(id);
  }
  for (let i = 0; i < missing.length; i += 90) { // D1 allows 100 bound parameters
    const part = missing.slice(i, i + 90);
    const { results } = await c.env.DB.prepare(`SELECT id,vec FROM ${table} WHERE id IN (${part.map(() => "?").join(",")})`)
      .bind(...part).all<{ id: number; vec: string }>();
    for (const r of results) {
      const v = decodeVec(r.vec);
      out.set(r.id, v);
      if (vecCache.size >= MAX_CACHED) vecCache.clear();
      vecCache.set(`${table}:${r.id}`, v);
    }
  }
  return out;
}

// ---------- chunking ----------

/**
 * Split on paragraphs, then sentences, then words, so a chunk never ends mid-word.
 * Neighbouring chunks share ~15% of text so a fact on a boundary is still found.
 */
export function chunkText(text: string, size: number): string[] {
  const clean = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const pieces: string[] = [];
  const push = (s: string) => {
    if (s.length <= size) { pieces.push(s); return; }
    const sentences = s.match(/[^.!?…\n]+[.!?…]*\s*/g) ?? [s];
    for (const sen of sentences) {
      if (sen.length <= size) { pieces.push(sen); continue; }
      let cur = "";
      for (let w of sen.split(" ")) {
        if (cur && (cur + " " + w).length > size) { pieces.push(cur); cur = ""; }
        while (w.length > size) { pieces.push(w.slice(0, size)); w = w.slice(size); } // URL, base64…
        cur = cur ? cur + " " + w : w;
      }
      if (cur) pieces.push(cur);
    }
  };
  for (const para of clean.split(/\n+/)) if (para.trim()) push(para.trim() + "\n");

  const overlap = Math.floor(size * 0.15);
  const out: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && (cur + p).length > size) {
      out.push(cur.trim());
      // carry the tail of the previous chunk, starting at a word boundary
      const tail = cur.slice(-overlap);
      cur = tail.includes(" ") ? tail.slice(tail.indexOf(" ") + 1) : "";
      if ((cur + p).length > size) cur = ""; // no room for overlap next to this piece
    }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ---------- notes ----------

export async function dropNoteIndex(c: Ctx, noteId: number) {
  await c.env.DB.prepare("DELETE FROM rag_chunks WHERE note_id=?").bind(noteId).run();
  await deleteByRef(c, "note", String(noteId)).catch((e) => console.error("vectorize drop note", e));
}

const chunkSize = (c: Ctx) => Math.min(2000, Math.max(150, Number(getS(c, "rag_chunk_size")) || 500));
/** The first chunk starts with the title; later chunks get it prepended for embedding only (context). */
const embedInput = (title: string, chunk: string, i: number) => (i === 0 ? chunk : `${title}\n${chunk}`);

type Pending = { noteId: number; title: string; chunks: string[] };

/** Chunks of a note, or null when the stored index already matches (no embedding spent). */
async function pendingFor(c: Ctx, noteId: number, title: string, body: string): Promise<Pending | null> {
  const chunks = chunkText(`${title}\n${body}`, chunkSize(c));
  const { results } = await c.env.DB.prepare("SELECT text, substr(vec,1,4)='f32:' AS fresh FROM rag_chunks WHERE note_id=? ORDER BY id")
    .bind(noteId).all<{ text: string; fresh: number }>();
  if (results.length === chunks.length && results.every((r, i) => r.fresh && r.text === chunks[i])) return null;
  return { noteId, title, chunks };
}

async function writeIndex(c: Ctx, items: Pending[]) {
  const all = items.flatMap((p) => p.chunks.map((ch, i) => embedInput(p.title, ch, i)));
  const vecs = all.length ? await embed(c, all) : [];
  if (vecs.length < all.length) throw new Error("embedding trả về thiếu vector");
  const stmts: D1PreparedStatement[] = [];
  const toUpsert: { id: string; values: Float32Array; metadata: Parameters<typeof upsertVectors>[1][number]["metadata"] }[] = [];
  let i = 0;
  for (const p of items) {
    stmts.push(c.env.DB.prepare("DELETE FROM rag_chunks WHERE note_id=?").bind(p.noteId));
    await deleteByRef(c, "note", String(p.noteId)).catch(() => {});
    let chunk = 0;
    for (const ch of p.chunks) {
      const v = vecs[i++];
      stmts.push(c.env.DB.prepare("INSERT INTO rag_chunks(note_id,text,vec) VALUES(?,?,?)").bind(p.noteId, ch, encodeVec(v)));
      toUpsert.push({
        id: vecId("note", String(p.noteId), chunk),
        values: v,
        metadata: { kind: "note", ref: String(p.noteId), title: p.title, text: ch, chunk },
      });
      chunk++;
    }
  }
  for (let j = 0; j < stmts.length; j += 50) await c.env.DB.batch(stmts.slice(j, j + 50));
  await upsertVectors(c, toUpsert).catch((e) => console.error("vectorize upsert notes", e));
}

export async function indexNote(c: Ctx, noteId: number, title: string, body: string) {
  const p = await pendingFor(c, noteId, title, body);
  if (p) await writeIndex(c, [p]);
}

/** Re-index every active note, skipping unchanged ones, embedding many chunks per call; drops orphaned/deleted chunks. */
async function reindexMemories(c: Ctx) {
  const { results } = await c.env.DB.prepare("SELECT id,text FROM memories").all<{ id: number; text: string }>();
  for (let i = 0; i < results.length; i += EMBED_BATCH) {
    const part = results.slice(i, i + EMBED_BATCH);
    const vecs = await embed(c, part.map((m) => m.text));
    if (vecs.length < part.length) throw new Error("embedding incomplete");
    await c.env.DB.batch(part.map((m, j) => c.env.DB.prepare("UPDATE memories SET vec=? WHERE id=?").bind(encodeVec(vecs[j]), m.id)));
    await upsertVectors(c, part.map((m, j) => ({
      id: vecId("memory", String(m.id), 0), values: vecs[j], metadata: { kind: "memory" as const, ref: String(m.id), text: m.text, chunk: 0 },
    })));
  }
}

export async function reindexAll(c: Ctx): Promise<number> {
  await c.env.DB.prepare("DELETE FROM rag_chunks WHERE note_id NOT IN (SELECT id FROM notes WHERE deleted_ms IS NULL)").run();
  const { results } = await c.env.DB.prepare("SELECT id,title,body FROM notes WHERE deleted_ms IS NULL").all<{ id: number; title: string; body: string }>();
  let batch: Pending[] = [];
  let n = 0;
  for (const note of results) {
    const p = await pendingFor(c, note.id, note.title, note.body);
    if (!p) continue;
    batch.push(p);
    n += p.chunks.length;
    if (n >= EMBED_BATCH) { await writeIndex(c, batch); batch = []; n = 0; }
  }
  if (batch.length) await writeIndex(c, batch);
  await reindexExpenses(c).catch((e) => console.error("reindexExpenses", e));
  await reindexMemories(c).catch((e) => console.error("reindexMemories", e));
  // The character's lore is embedded again at the next reply (ensureLoreIndexed).
  for (const k of Object.keys(c.s)) if (k.startsWith("lore_ver:")) await delS(c, k);
  return results.length;
}

const words = (s: string) => new Set(s.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]{2,}/gu) ?? []);

export async function searchNotes(c: Ctx, query: string, qvec?: Float32Array | null): Promise<{ note_id: number; title: string; text: string; score: number }[]> {
  const k = Math.max(1, Number(getS(c, "rag_top_k")) || 4);
  const min = Number(getS(c, "rag_min_score")) || 0.4;
  const q = qvec ?? (await embedQuery(c, query));
  if (!q) return [];

  // Prefer Cloudflare Vectorize when bound (scales beyond loading every D1 vector).
  if (hasVectorize(c)) {
    const tinMoi = query.match(/Tin mới:\s*([\s\S]+)$/i)?.[1]?.trim();
    const qw = words([tinMoi, query].filter(Boolean).join(" "));
    const hits = await queryVectors(c, q, { topK: Math.min(50, k * 6), kind: "note" });
    const perNote = new Map<number, number>();
    const out: { note_id: number; title: string; text: string; score: number }[] = [];
    for (const h of hits) {
      const noteId = Number(h.metadata.ref);
      if (!Number.isFinite(noteId)) continue;
      const title = h.metadata.title ?? "";
      const text = h.metadata.text;
      let hit = 0;
      let titleHit = 0;
      if (qw.size) {
        const titleW = words(title);
        const bodyW = words(text);
        for (const w of qw) {
          if (titleW.has(w)) { hit++; titleHit++; }
          else if (bodyW.has(w)) hit++;
        }
      }
      const kw = qw.size ? hit / qw.size : 0;
      const score = h.score + 0.14 * kw + (qw.size ? 0.08 * (titleHit / qw.size) : 0);
      if (h.score < min - 0.08 && score < min) continue;
      const used = perNote.get(noteId) ?? 0;
      if (used >= 2) continue;
      perNote.set(noteId, used + 1);
      out.push({ note_id: noteId, title, text: text.slice(0, 600), score });
      if (out.length >= k) break;
    }
    if (out.length) return out;
    // Empty Vectorize (not reindexed yet) → fall through to D1.
  }

  const { results } = await c.env.DB.prepare(
    "SELECT r.id,r.note_id,r.text,n.title FROM rag_chunks r JOIN notes n ON n.id=r.note_id WHERE n.deleted_ms IS NULL ORDER BY r.id DESC LIMIT 5000",
  ).all<{ id: number; note_id: number; text: string; title: string }>();
  if (!results.length) return [];
  const vecs = await vectorsFor(c, "rag_chunks", results.map((r) => r.id));
  // Keyword side prefers the newest user line when the query was context-expanded.
  const tinMoi = query.match(/Tin mới:\s*([\s\S]+)$/i)?.[1]?.trim();
  const qw = words([tinMoi, query].filter(Boolean).join(" "));
  const scored = results.map((r) => {
    const v = vecs.get(r.id);
    const sem = v ? cos(q, v) : 0;
    const titleW = words(r.title);
    const bodyW = words(r.text);
    let hit = 0;
    let titleHit = 0;
    if (qw.size) {
      for (const w of qw) {
        if (titleW.has(w)) { hit++; titleHit++; }
        else if (bodyW.has(w)) hit++;
      }
    }
    const kw = qw.size ? hit / qw.size : 0;
    const titleBoost = qw.size ? 0.08 * (titleHit / qw.size) : 0;
    return { ...r, sem, score: sem + 0.14 * kw + titleBoost };
  });
  // Soft floor: keep near-misses when keyword overlap is strong (names, codes).
  const floor = Math.max(0.28, min - 0.08);
  const perNote = new Map<number, number>();
  const out: { note_id: number; title: string; text: string; score: number }[] = [];
  for (const r of scored
    .filter((r) => r.sem >= min || (r.sem >= floor && r.score >= min))
    .sort((a, b) => b.score - a.score)) {
    const used = perNote.get(r.note_id) ?? 0;
    if (used >= 2) continue;
    perNote.set(r.note_id, used + 1);
    out.push({ note_id: r.note_id, title: r.title, text: r.text.slice(0, 600), score: r.score });
    if (out.length >= k) break;
  }
  return out;
}

// ---------- persona lore ----------

const loreCache = new Map<string, { ver: string; rows: { id: number; kind: string; text: string; vec: Float32Array }[] }>();

/** (Re)embed a persona's lore when it is missing, its version changed or the embedding model changed. */
export async function ensureLoreIndexed(c: Ctx, p: Persona) {
  const key = `lore_ver:${p.id}`;
  const ver = `${p.version}|${modelFor(c, "embed")}|f32|vz`;
  if (c.s[key] === ver) return;
  const vecs = await embed(c, p.lore.map((l) => l.text));
  const stmts = [
    c.env.DB.prepare("DELETE FROM lore_chunks WHERE persona=?").bind(p.id),
    ...p.lore.slice(0, vecs.length).map((l, j) =>
      c.env.DB.prepare("INSERT INTO lore_chunks(persona,kind,text,vec) VALUES(?,?,?,?)").bind(p.id, l.kind, l.text, encodeVec(vecs[j]))),
  ];
  await c.env.DB.batch(stmts);
  await deleteByRef(c, "lore", p.id, Math.max(64, p.lore.length + 8)).catch(() => {});
  await upsertVectors(
    c,
    p.lore.slice(0, vecs.length).map((l, j) => ({
      id: vecId("lore", p.id, j),
      values: vecs[j],
      metadata: { kind: "lore", ref: p.id, text: l.text, chunk: j, lore_kind: l.kind },
    })),
  ).catch((e) => console.error("vectorize upsert lore", e));
  loreCache.delete(p.id);
  for (const k of [...vecCache.keys()]) {
    if (k.startsWith("lore_chunks:")) vecCache.delete(k);
  }
  await setS(c, key, ver);
}

/** Best-matching lore: up to 2 dialogue examples + 3 other snippets (cached in isolate RAM). */
export async function searchLore(c: Ctx, p: Persona, q: Float32Array): Promise<{ kind: string; text: string }[]> {
  await ensureLoreIndexed(c, p);
  if (hasVectorize(c)) {
    const hits = await queryVectors(c, q, { topK: 12, kind: "lore", ref: p.id });
    const ex = hits.filter((h) => h.metadata.lore_kind === "example" && h.score >= 0.3).slice(0, 2);
    const other = hits.filter((h) => h.metadata.lore_kind !== "example" && h.score >= 0.35).slice(0, 3);
    const out = [...other, ...ex].map((h) => ({ kind: h.metadata.lore_kind || "lore", text: h.metadata.text }));
    if (out.length) return out;
  }
  const ver = `${p.version}|${modelFor(c, "embed")}|f32|vz`;
  let cached = loreCache.get(p.id);
  if (!cached || cached.ver !== ver) {
    const { results } = await c.env.DB.prepare("SELECT id,kind,text FROM lore_chunks WHERE persona=?")
      .bind(p.id).all<{ id: number; kind: string; text: string }>();
    const vecs = await vectorsFor(c, "lore_chunks", results.map((r) => r.id));
    const rows = results.filter((r) => vecs.has(r.id)).map((r) => ({ ...r, vec: vecs.get(r.id)! }));
    cached = { ver, rows };
    loreCache.set(p.id, cached);
  }
  const ex = topK(cached.rows.filter((r) => r.kind === "example"), q, 2, 0.3);
  const other = topK(cached.rows.filter((r) => r.kind !== "example"), q, 3, 0.35);
  return [...other, ...ex];
}

// ---------- expenses RAG ----------

type ExpenseIndexInput = {
  id: number;
  code: string;
  date: string;
  time: string;
  category: string;
  description: string;
  amount: number;
  wallet_name?: string;
  merchant?: string;
  note?: string;
};

function expenseChunkText(e: ExpenseIndexInput): string {
  const amt = String(Math.round(e.amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "đ";
  return [
    `[${e.code}]`,
    `${e.date}${e.time ? " " + e.time : ""}`,
    e.category,
    e.description,
    amt,
    e.wallet_name ? `ví ${e.wallet_name}` : "",
    e.merchant ? `tại ${e.merchant}` : "",
    e.note || "",
  ]
    .filter(Boolean)
    .join(" | ");
}

export async function indexExpense(c: Ctx, e: ExpenseIndexInput) {
  const text = expenseChunkText(e);
  const [vec] = await embed(c, [text]);
  if (!vec) return;
  await c.env.DB.prepare(
    "INSERT INTO expense_chunks(expense_id,text,vec) VALUES(?,?,?) ON CONFLICT(expense_id) DO UPDATE SET text=excluded.text, vec=excluded.vec",
  )
    .bind(e.id, text, encodeVec(vec))
    .run();
  await upsertVectors(c, [{
    id: vecId("expense", String(e.id), 0),
    values: vec,
    metadata: { kind: "expense", ref: String(e.id), text, chunk: 0 },
  }]).catch((err) => console.error("vectorize upsert expense", err));
}

export async function dropExpenseIndex(c: Ctx, expenseId: number) {
  await c.env.DB.prepare("DELETE FROM expense_chunks WHERE expense_id=?").bind(expenseId).run();
  await deleteVectors(c, [vecId("expense", String(expenseId), 0)]).catch((e) => console.error("vectorize drop expense", e));
}

export async function reindexExpenses(c: Ctx): Promise<number> {
  await c.env.DB.prepare("DELETE FROM expense_chunks WHERE expense_id NOT IN (SELECT id FROM expenses WHERE deleted_ms IS NULL)").run();
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.code, e.date, e.time, e.category, e.description, e.amount, e.merchant, e.note, w.name AS wallet_name
     FROM expenses e JOIN wallets w ON w.id = e.wallet_id
     WHERE e.deleted_ms IS NULL AND e.id NOT IN (SELECT expense_id FROM expense_chunks)
     ORDER BY e.id DESC LIMIT 300`,
  ).all<ExpenseIndexInput>();
  if (!results.length) return 0;
  const texts = results.map(expenseChunkText);
  const vecs = await embed(c, texts);
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < results.length && i < vecs.length; i++) {
    stmts.push(
      c.env.DB.prepare(
        "INSERT INTO expense_chunks(expense_id,text,vec) VALUES(?,?,?) ON CONFLICT(expense_id) DO UPDATE SET text=excluded.text, vec=excluded.vec",
      ).bind(results[i].id, texts[i], encodeVec(vecs[i])),
    );
  }
  for (let j = 0; j < stmts.length; j += 50) await c.env.DB.batch(stmts.slice(j, j + 50));
  await upsertVectors(
    c,
    results.slice(0, vecs.length).map((e, i) => ({
      id: vecId("expense", String(e.id), 0),
      values: vecs[i],
      metadata: { kind: "expense", ref: String(e.id), text: texts[i], chunk: 0 },
    })),
  ).catch((e) => console.error("vectorize reindex expenses", e));
  return results.length;
}

/** Hybrid semantic + keyword search over past expenses for RAG & auto-recording. */
export async function searchExpenses(
  c: Ctx,
  query: string,
  qvec?: Float32Array | null,
  opts?: { topK?: number; minScore?: number },
): Promise<{ expense_id: number; text: string; score: number }[]> {
  const k = opts?.topK ?? 6;
  const min = opts?.minScore ?? 0.38;
  const q = qvec ?? (await embedQuery(c, query));
  if (!q) return [];
  const qw = words(query);

  if (hasVectorize(c)) {
    const hits = await queryVectors(c, q, { topK: Math.min(50, k * 3), kind: "expense" });
    const out = hits
      .map((h) => {
        let hit = 0;
        if (qw.size) {
          const tw = words(h.metadata.text);
          for (const w of qw) if (tw.has(w)) hit++;
        }
        return {
          expense_id: Number(h.metadata.ref),
          text: h.metadata.text,
          sem: h.score,
          score: h.score + 0.12 * (qw.size ? hit / qw.size : 0),
        };
      })
      .filter((r) => Number.isFinite(r.expense_id) && r.sem >= min)
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map(({ expense_id, text, score }) => ({ expense_id, text, score }));
    if (out.length) return out;
  }

  const { results } = await c.env.DB.prepare(
    `SELECT ec.id, ec.expense_id, ec.text
     FROM expense_chunks ec JOIN expenses e ON e.id = ec.expense_id
     WHERE e.deleted_ms IS NULL ORDER BY ec.id DESC LIMIT 2000`,
  ).all<{ id: number; expense_id: number; text: string }>();
  if (!results.length) return [];
  const vecs = await vectorsFor(c, "expense_chunks", results.map((r) => r.id));
  return results
    .map((r) => {
      const v = vecs.get(r.id);
      const sem = v ? cos(q, v) : 0;
      let hit = 0;
      if (qw.size) {
        const tw = words(r.text);
        for (const w of qw) if (tw.has(w)) hit++;
      }
      return { expense_id: r.expense_id, text: r.text, sem, score: sem + 0.12 * (qw.size ? hit / qw.size : 0) };
    })
    .filter((r) => r.sem >= min)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ expense_id, text, score }) => ({ expense_id, text, score }));
}
