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
