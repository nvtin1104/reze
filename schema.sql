-- Single source of truth for the D1 schema (consolidated 2026-12-01).
-- Idempotent: CREATE … IF NOT EXISTS only. Future changes go in migrations/0002_*.sql.
-- Sync columns: updated_ms = logical edit time (newest edit wins), mod_ms = server write time
-- (the /api/sync cursor), client_id = id minted by the desktop app, deleted_ms = soft delete.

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
  kind       TEXT NOT NULL DEFAULT 'text', -- text | checklist
  color      TEXT NOT NULL DEFAULT '',     -- '' | ivory | mint | yellow | sage | peach
  pinned     INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0,
  ts         INTEGER NOT NULL,
  updated_ts INTEGER NOT NULL,
  client_id  TEXT,
  deleted_ms INTEGER,
  updated_ms INTEGER NOT NULL DEFAULT 0,
  mod_ms     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_client ON notes(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notes_mod ON notes(mod_ms);
CREATE INDEX IF NOT EXISTS idx_notes_keep ON notes(deleted_ms, archived, pinned, updated_ms);

-- Todos: optional due time; remind_ts is when the cron sends the Telegram reminder
CREATE TABLE IF NOT EXISTS todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '',
  pinned     INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0,
  due_ts     INTEGER,
  remind_ts  INTEGER,
  done       INTEGER NOT NULL DEFAULT 0,
  notified   INTEGER NOT NULL DEFAULT 0,
  ts         INTEGER NOT NULL,
  repeat     TEXT NOT NULL DEFAULT 'none', -- none | daily | weekdays | weekly:<mask>
  all_day    INTEGER NOT NULL DEFAULT 0,
  priority   INTEGER NOT NULL DEFAULT 0, -- 0 = normal, 1 = urgent ("Gấp")
  client_id  TEXT,
  deleted_ms INTEGER,
  updated_ms INTEGER NOT NULL DEFAULT 0,
  mod_ms     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_client ON todos(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_todos_mod ON todos(mod_ms);
CREATE INDEX IF NOT EXISTS idx_todos_remind ON todos(done, notified, remind_ts);
CREATE INDEX IF NOT EXISTS idx_todos_keep ON todos(deleted_ms, archived, pinned, done, due_ts);
CREATE INDEX IF NOT EXISTS idx_todos_priority ON todos(priority) WHERE priority = 1 AND deleted_ms IS NULL;

-- Attachments of notes/todos reference rows in `files` (stored in R2)
CREATE TABLE IF NOT EXISTS attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('note','todo')),
  owner_id   INTEGER NOT NULL,
  file_id    INTEGER NOT NULL,
  UNIQUE (owner_type, owner_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_attach_owner ON attachments(owner_type, owner_id);

-- Embeddings of note chunks for RAG (vec = f32:base64 or legacy JSON)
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

-- ---------- life: personal finance ----------

CREATE TABLE IF NOT EXISTS wallets (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  is_debt         INTEGER NOT NULL DEFAULT 0, -- 1 = debt wallet (never blocked on negative)
  initial_balance INTEGER NOT NULL DEFAULT 0, -- VND integer
  aliases         TEXT NOT NULL DEFAULT '[]', -- JSON array of lowercase aliases
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wallet_transfers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  date           TEXT NOT NULL,               -- yyyy-mm-dd
  wallet_id      INTEGER NOT NULL REFERENCES wallets(id),
  amount         INTEGER NOT NULL,            -- positive = in, negative = out
  transfer_group TEXT NOT NULL DEFAULT '',    -- shared id for paired wallet-to-wallet transfers
  note           TEXT NOT NULL DEFAULT '',
  ts             INTEGER NOT NULL,
  deleted_ms     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wt_wallet ON wallet_transfers(wallet_id, deleted_ms);
CREATE INDEX IF NOT EXISTS idx_wt_date ON wallet_transfers(date);

CREATE TABLE IF NOT EXISTS expenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT NOT NULL UNIQUE,          -- CT-YYMMDD-NN
  date         TEXT NOT NULL,                 -- yyyy-mm-dd
  time         TEXT NOT NULL DEFAULT '',      -- HH:mm
  category     TEXT NOT NULL,
  description  TEXT NOT NULL,
  qty          REAL NOT NULL DEFAULT 1,
  unit         TEXT NOT NULL DEFAULT 'lần',
  unit_price   INTEGER NOT NULL DEFAULT 0,
  amount       INTEGER NOT NULL,
  wallet_id    INTEGER NOT NULL REFERENCES wallets(id),
  merchant     TEXT NOT NULL DEFAULT '',
  receipt_code TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL DEFAULT 'text',  -- text | photo | statement | web
  file_id      INTEGER,
  note         TEXT NOT NULL DEFAULT '',
  ts           INTEGER NOT NULL,
  deleted_ms   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_exp_date ON expenses(date, deleted_ms);
CREATE INDEX IF NOT EXISTS idx_exp_wallet ON expenses(wallet_id, deleted_ms);
CREATE INDEX IF NOT EXISTS idx_exp_active_date_cat ON expenses(deleted_ms, date, category, amount);

CREATE TABLE IF NOT EXISTS pending_life_actions (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,                   -- expense | transfer | reconcile
  payload    TEXT NOT NULL,                   -- JSON
  reason     TEXT NOT NULL DEFAULT '',
  created_ts INTEGER NOT NULL,
  expires_ts INTEGER NOT NULL
);

CREATE VIEW IF NOT EXISTS v_wallet_balances AS
SELECT
  w.id,
  w.name,
  w.is_debt,
  w.initial_balance,
  w.aliases,
  w.sort_order,
  COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.wallet_id = w.id AND e.deleted_ms IS NULL), 0) AS total_spent,
  COALESCE((SELECT SUM(t.amount) FROM wallet_transfers t WHERE t.wallet_id = w.id AND t.deleted_ms IS NULL AND t.amount > 0), 0) AS total_in,
  COALESCE((SELECT SUM(-t.amount) FROM wallet_transfers t WHERE t.wallet_id = w.id AND t.deleted_ms IS NULL AND t.amount < 0), 0) AS total_out,
  w.initial_balance
    - COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.wallet_id = w.id AND e.deleted_ms IS NULL), 0)
    + COALESCE((SELECT SUM(t.amount) FROM wallet_transfers t WHERE t.wallet_id = w.id AND t.deleted_ms IS NULL), 0) AS current_balance
FROM wallets w
ORDER BY w.sort_order, w.id;

INSERT OR IGNORE INTO wallets(name, is_debt, initial_balance, aliases, sort_order) VALUES
  ('Tiền mặt',          0, 0, '["tiền mặt","cash","tm"]', 1),
  ('Chuyển khoản',      0, 0, '["chuyển khoản","ck","bank","vcb","ngân hàng"]', 2),
  ('Thẻ',               0, 0, '["thẻ","card"]', 3),
  ('Ví điện tử',        0, 0, '["ví điện tử","momo","zalopay","ví"]', 4),
  ('VTS MoMo (ghi nợ)', 1, 0, '["vts momo","ví trả sau","vts","trả sau"]', 5);

-- Embeddings of expenses for RAG / Vectorize sync
CREATE TABLE IF NOT EXISTS expense_chunks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id INTEGER NOT NULL UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  vec        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exp_chunk_eid ON expense_chunks(expense_id);

-- Telegram messages accepted but not finished. The webhook answers Telegram right away and works in the
-- background, which Cloudflare may cut off after 30s; the cron picks up whatever is still here.
CREATE TABLE IF NOT EXISTS tg_inbox (
  update_id INTEGER PRIMARY KEY,
  body      TEXT NOT NULL,               -- the update as JSON
  tries     INTEGER NOT NULL DEFAULT 0,
  lease     INTEGER NOT NULL,            -- being worked on until (unix seconds)
  logged    INTEGER NOT NULL DEFAULT 0,  -- already in the chat history
  done      TEXT NOT NULL DEFAULT ''     -- what was written so far: a retry reports it instead of writing twice
);

-- Failed web password attempts per address
CREATE TABLE IF NOT EXISTS auth_attempts (
  ip    TEXT PRIMARY KEY,
  n     INTEGER NOT NULL,
  since INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
CREATE INDEX IF NOT EXISTS idx_login_requests_ip ON login_requests(ip, created);

-- Expenses that repeat every month (rent, internet…), booked by the cron on their day
CREATE TABLE IF NOT EXISTS recurring_expenses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  description TEXT NOT NULL,
  category    TEXT NOT NULL,
  amount      INTEGER NOT NULL,
  wallet_id   INTEGER NOT NULL REFERENCES wallets(id),
  day         INTEGER NOT NULL,            -- 1-31; the last day in shorter months
  active      INTEGER NOT NULL DEFAULT 1,
  start_month TEXT NOT NULL                -- first yyyy-mm to book
);
-- One row per month booked: its key makes booking the same month twice impossible
CREATE TABLE IF NOT EXISTS recurring_runs (
  recurring_id INTEGER NOT NULL,
  month        TEXT NOT NULL,
  PRIMARY KEY (recurring_id, month)
);
