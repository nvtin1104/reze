-- Todo priority: 0 = normal, 1 = urgent ("Gấp")
ALTER TABLE todos ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_todos_priority ON todos(priority) WHERE priority = 1 AND deleted_ms IS NULL;
