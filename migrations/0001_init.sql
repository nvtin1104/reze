-- 0001_init: full schema (consolidated 2026-11-23); notes/todos/messages/files, sync, RAG,
-- AI personas + memory, clipboard history, Telegram login. Future changes go in 0002_*.sql.

-- Single source of truth for the D1 schema. Idempotent: safe to re-run (pnpm db:remote), CREATE ... IF NOT EXISTS only.
-- Sync columns: updated_ms = logical edit time (newest edit wins), mod_ms = server write time (the /api/sync cursor),
-- client_id = id minted by the desktop app (idempotent push), deleted_ms = soft delete (tombstone).

CREATE TABLE IF NOT EXISTS messages (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  dir     TEXT NOT NULL CHECK (dir IN ('in','out')),
  src     TEXT NOT NULL DEFAULT 'telegram', -- telegram | web | app | ai | system
  text    TEXT NOT NULL DEFAULT '',
  ts      INTEGER NOT NULL,
  file_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);

CREATE TABLE IF NOT EXISTS files (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  r2_key  TEXT NOT NULL,
  name    TEXT NOT NULL,
  mime    TEXT NOT NULL DEFAULT 'application/octet-stream',
  size    INTEGER NOT NULL DEFAULT 0,
  dir     TEXT NOT NULL CHECK (dir IN ('in','out')),
  chat_id TEXT,
  ts      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Telegram update ids already handled (webhook dedupe; old rows pruned by the Worker).
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  ts        INTEGER NOT NULL
);

-- Notes: title + body, optional attachments (images/files)
CREATE TABLE IF NOT EXISTS notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  ts         INTEGER NOT NULL,
  updated_ts INTEGER NOT NULL,
  client_id  TEXT,
  deleted_ms INTEGER,
  updated_ms INTEGER NOT NULL DEFAULT 0,
  mod_ms     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_client ON notes(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_mod ON notes(mod_ms);

-- Todos: optional due time; remind_ts is when the cron sends the Telegram reminder
CREATE TABLE IF NOT EXISTS todos (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  title     TEXT NOT NULL,
  body      TEXT NOT NULL DEFAULT '',
  due_ts    INTEGER,
  remind_ts INTEGER,
  done      INTEGER NOT NULL DEFAULT 0,
  notified  INTEGER NOT NULL DEFAULT 0,
  ts        INTEGER NOT NULL,
  repeat     TEXT NOT NULL DEFAULT 'none', -- none | daily | weekdays | weekly:<mask>
  all_day    INTEGER NOT NULL DEFAULT 0,
  client_id  TEXT,
  deleted_ms INTEGER,
  updated_ms INTEGER NOT NULL DEFAULT 0,
  mod_ms     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_client ON todos(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_todos_mod ON todos(mod_ms);
CREATE INDEX IF NOT EXISTS idx_todos_remind ON todos(done, notified, remind_ts);

-- Attachments of notes/todos reference rows in `files` (stored in R2)
CREATE TABLE IF NOT EXISTS attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('note','todo')),
  owner_id   INTEGER NOT NULL,
  file_id    INTEGER NOT NULL,
  UNIQUE (owner_type, owner_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_attach_owner ON attachments(owner_type, owner_id);

-- Embeddings of note chunks for RAG (vec = JSON array)
CREATE TABLE IF NOT EXISTS rag_chunks (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL,
  text    TEXT NOT NULL,
  vec     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rag_note ON rag_chunks(note_id);

-- Clipboard history shared by the PC app (Ctrl+C), the bot (/copy) and the web
CREATE TABLE IF NOT EXISTS clips (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  src  TEXT NOT NULL,        -- 'pc' | 'telegram' | 'web'
  ts   INTEGER NOT NULL      -- unix seconds
);

-- Character lore for persona role-play, embedded for RAG (seeded from code: src/ai/personas)
CREATE TABLE IF NOT EXISTS lore_chunks (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT NOT NULL,
  kind    TEXT NOT NULL,     -- 'trait' | 'speech' | 'example' | 'backstory' | 'boundary'
  text    TEXT NOT NULL,
  vec     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lore_persona ON lore_chunks(persona);

-- Long-term facts the AI remembers about the user
CREATE TABLE IF NOT EXISTS memories (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  vec  TEXT NOT NULL,
  src  TEXT NOT NULL DEFAULT 'auto',  -- 'auto' | 'manual'
  ts   INTEGER NOT NULL
);

-- Telegram login: a browser asks, the owner confirms in the bot, the browser gets a session
CREATE TABLE IF NOT EXISTS login_requests (
  id        TEXT PRIMARY KEY,          -- appears in the t.me link / QR
  poll_hash TEXT NOT NULL,             -- sha256 of the secret only the requesting browser holds
  code      TEXT NOT NULL,             -- 4 digits shown on screen and in Telegram
  ua        TEXT NOT NULL DEFAULT '',
  ip        TEXT NOT NULL DEFAULT '',
  place     TEXT NOT NULL DEFAULT '',
  status    TEXT NOT NULL DEFAULT 'pending', -- pending | approved | denied | done
  pushed    INTEGER NOT NULL DEFAULT 0,      -- confirmation sent to Telegram
  created   INTEGER NOT NULL
);

-- Web sessions created by a confirmed Telegram login (token stored hashed)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  label      TEXT NOT NULL DEFAULT '',
  created    INTEGER NOT NULL,
  last_used  INTEGER NOT NULL,
  expires    INTEGER NOT NULL
);
