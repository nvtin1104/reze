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
