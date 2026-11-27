-- Google Keep-style fields for notes and todos (all defaulted, safe for existing rows & desktop sync)

ALTER TABLE notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE notes ADD COLUMN color TEXT NOT NULL DEFAULT '';
ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notes ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

ALTER TABLE todos ADD COLUMN color TEXT NOT NULL DEFAULT '';
ALTER TABLE todos ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE todos ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_notes_keep ON notes(deleted_ms, archived, pinned, updated_ms);
CREATE INDEX IF NOT EXISTS idx_todos_keep ON todos(deleted_ms, archived, pinned, done, due_ts);
