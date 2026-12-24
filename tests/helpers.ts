import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** In-memory D1 with the real schema, and a Workers AI stub that answers `ai` (default: no actions). */
export function makeCtx(ai: (input: any) => string = () => '{"actions":[]}') {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const prepare = (sql: string) => {
    let args: any[] = [];
    const st = {
      bind(...a: any[]) {
        if (a.length > 100) throw new Error("too many SQL variables"); // D1 limit
        args = a;
        return st;
      },
      exec() {
        const r = db.prepare(sql).run(...args);
        return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      },
      async run() { return st.exec(); },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
    };
    return st;
  };
  /** Like D1: all statements or none. */
  const batch = async (stmts: any[]) => {
    db.exec("BEGIN");
    try {
      const out = stmts.map((s) => s.exec());
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const calls: any[] = [];
  const deleted: string[] = [];
  const c: any = {
    env: {
      DB: { prepare, batch },
      FILES: { delete: async (k: string) => { deleted.push(k); } },
      AI: {
        run: async (_model: string, input: any) => {
          if (input.text) return { data: input.text.map(() => [1, 0, 0]) };
          calls.push(input);
          return { response: ai(input) };
        },
      },
    },
    s: {}, dbOk: true,
  };
  const rows = (sql: string) => db.prepare(sql).all().map((r) => ({ ...r })) as any[];
  return { c, rows, calls, db, deleted };
}
