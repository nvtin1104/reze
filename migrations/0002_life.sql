-- 0002_life: personal finance (wallets, transfers, expenses, pending confirmations)

CREATE TABLE IF NOT EXISTS wallets (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  is_debt         INTEGER NOT NULL DEFAULT 0, -- 1 = debt wallet (negative balance = owed, never blocked)
  initial_balance INTEGER NOT NULL DEFAULT 0, -- VND integer
  aliases         TEXT NOT NULL DEFAULT '[]', -- JSON array of lowercase aliases
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wallet_transfers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  date           TEXT NOT NULL,               -- yyyy-mm-dd
  wallet_id      INTEGER NOT NULL REFERENCES wallets(id),
  amount         INTEGER NOT NULL,            -- positive = in (deposit/income), negative = out (withdraw/transfer)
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
  category     TEXT NOT NULL,                 -- 11 standard categories
  description  TEXT NOT NULL,
  qty          REAL NOT NULL DEFAULT 1,
  unit         TEXT NOT NULL DEFAULT 'lần',
  unit_price   INTEGER NOT NULL DEFAULT 0,    -- rounded VND
  amount       INTEGER NOT NULL,              -- actual paid VND
  wallet_id    INTEGER NOT NULL REFERENCES wallets(id),
  merchant     TEXT NOT NULL DEFAULT '',
  receipt_code TEXT NOT NULL DEFAULT '',      -- HD-YYMMDD-NN
  source       TEXT NOT NULL DEFAULT 'text',  -- text | photo | statement | web
  file_id      INTEGER,
  note         TEXT NOT NULL DEFAULT '',
  ts           INTEGER NOT NULL,
  deleted_ms   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_exp_date ON expenses(date, deleted_ms);
CREATE INDEX IF NOT EXISTS idx_exp_wallet ON expenses(wallet_id, deleted_ms);

-- Draft actions awaiting inline-button confirmation (negative balance, photo OCR preview, duplicate warning)
CREATE TABLE IF NOT EXISTS pending_life_actions (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,                   -- expense | transfer | reconcile
  payload    TEXT NOT NULL,                   -- JSON
  reason     TEXT NOT NULL DEFAULT '',        -- negative_balance | photo_preview | duplicate | reconcile
  created_ts INTEGER NOT NULL,
  expires_ts INTEGER NOT NULL
);

-- Wallet balances view (replaces Vi!A4:F8)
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

-- Seed default 5 wallets matching life/_shared/config.json
INSERT OR IGNORE INTO wallets(name, is_debt, initial_balance, aliases, sort_order) VALUES
  ('Tiền mặt',          0, 0, '["tiền mặt","cash","tm"]', 1),
  ('Chuyển khoản',      0, 0, '["chuyển khoản","ck","bank","vcb","ngân hàng"]', 2),
  ('Thẻ',               0, 0, '["thẻ","card"]', 3),
  ('Ví điện tử',        0, 0, '["ví điện tử","momo","zalopay","ví"]', 4),
  ('VTS MoMo (ghi nợ)', 1, 0, '["vts momo","ví trả sau","vts","trả sau"]', 5);
