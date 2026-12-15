-- Owner, 2026-12-12: friends. A request is a row (a asked b); accepted = 1 makes them friends both ways.
-- Only the nick and the id of a friend are shown; logins never.
CREATE TABLE friends (
  a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX friends_b ON friends(b);
