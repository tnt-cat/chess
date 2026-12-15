-- Accounts and the owner's lab (cloud/worker.mjs). Cloudflare D1 (SQLite).
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nick TEXT NOT NULL,
  nick_key TEXT NOT NULL UNIQUE,        -- lower case, for uniqueness and login
  hash TEXT NOT NULL,                   -- HMAC(pepper, salt || key from the browser), hex
  salt TEXT NOT NULL,                   -- random, hex
  role TEXT NOT NULL DEFAULT 'user',    -- 'user' or 'owner' (set by .github/workflows/owner.yml)
  totp TEXT,                            -- encrypted secret of the authenticator app, when on
  totp_pending TEXT,                    -- encrypted secret while being set up
  recovery TEXT,                        -- JSON list of HMACs of one-time recovery codes
  failed INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,          -- SHA-256 of the cookie value, hex
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Attempts per key (IP or nick) and time window, against password guessing.
CREATE TABLE rate (
  key TEXT NOT NULL,
  win INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (key, win)
);

-- Lab files of a user (bots.json, sandbox.json, G<n>.json), gzip + base64.
CREATE TABLE lab_files (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  size INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, name)
);

-- Which device runs the lab now (one at a time).
CREATE TABLE lab_lease (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  device TEXT NOT NULL,
  until INTEGER NOT NULL
);
