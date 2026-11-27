-- 0003_expense_rag: semantic vector index for expenses so AI can recall past spending & auto-fill patterns
CREATE TABLE IF NOT EXISTS expense_chunks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id INTEGER NOT NULL UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  vec        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exp_chunk_eid ON expense_chunks(expense_id);
