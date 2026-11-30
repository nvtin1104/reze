import { Ctx } from "../config";

/** Metadata stored alongside each Vectorize vector (keep small; text is truncated). */
export type VecMeta = {
  kind: "note" | "lore" | "memory" | "expense";
  ref: string; // note_id / persona / memory_id / expense_id
  title?: string;
  text: string;
  chunk?: number;
  lore_kind?: string;
};

export const hasVectorize = (c: Ctx): boolean => Boolean(c.env.VECTORIZE);

const META_TEXT = 800;

export function vecId(kind: VecMeta["kind"], ref: string, chunk = 0): string {
  return `${kind}:${ref}:${chunk}`;
}

/** Upsert vectors in batches of 100 (Vectorize limit). */
export async function upsertVectors(
  c: Ctx,
  items: { id: string; values: Float32Array | number[]; metadata: VecMeta }[],
): Promise<void> {
  const index = c.env.VECTORIZE;
  if (!index || !items.length) return;
  for (let i = 0; i < items.length; i += 100) {
    const part = items.slice(i, i + 100).map((it) => ({
      id: it.id,
      values: Array.from(it.values),
      metadata: {
        kind: it.metadata.kind,
        ref: String(it.metadata.ref),
        title: (it.metadata.title ?? "").slice(0, 120),
        text: it.metadata.text.slice(0, META_TEXT),
        chunk: it.metadata.chunk ?? 0,
        lore_kind: it.metadata.lore_kind ?? "",
      },
    }));
    await index.upsert(part);
  }
}

export async function deleteVectors(c: Ctx, ids: string[]): Promise<void> {
  const index = c.env.VECTORIZE;
  if (!index || !ids.length) return;
  for (let i = 0; i < ids.length; i += 1000) {
    await index.deleteByIds(ids.slice(i, i + 1000));
  }
}

/** Delete note/expense chunks by deterministic ids `kind:ref:0..n-1`. */
export async function deleteByRef(c: Ctx, kind: VecMeta["kind"], ref: string, maxChunks = 64): Promise<void> {
  const ids = Array.from({ length: maxChunks }, (_, i) => vecId(kind, ref, i));
  await deleteVectors(c, ids);
}

export type VecHit = { id: string; score: number; metadata: VecMeta };

/** Query Vectorize; falls back to [] when binding is missing. */
export async function queryVectors(
  c: Ctx,
  q: Float32Array,
  opts: { topK: number; kind?: VecMeta["kind"]; ref?: string },
): Promise<VecHit[]> {
  const index = c.env.VECTORIZE;
  if (!index) return [];
  const filter: Record<string, string> = {};
  if (opts.kind) filter.kind = opts.kind;
  if (opts.ref) filter.ref = opts.ref;
  const res = await index.query(Array.from(q), {
    topK: Math.min(50, Math.max(1, opts.topK)),
    returnMetadata: "all",
    ...(Object.keys(filter).length ? { filter } : {}),
  });
  return (res.matches ?? []).map((m) => {
    const md = (m.metadata ?? {}) as Record<string, unknown>;
    return {
      id: m.id,
      score: m.score ?? 0,
      metadata: {
        kind: (md.kind as VecMeta["kind"]) || "note",
        ref: String(md.ref ?? ""),
        title: md.title ? String(md.title) : undefined,
        text: String(md.text ?? ""),
        chunk: Number(md.chunk ?? 0),
        lore_kind: md.lore_kind ? String(md.lore_kind) : undefined,
      },
    };
  });
}
