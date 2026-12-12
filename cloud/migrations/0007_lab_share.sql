-- Owner, 2026-12-11/12: all the owner's devices compute the lab together. The device holding the lease
-- (it moves by itself when that device is gone) runs the lab and puts games it cannot play itself into
-- chunks; the other devices take chunks by their power and send the results back.
CREATE TABLE lab_chunks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,                    -- chosen by the lab's device
  jobs TEXT NOT NULL,                   -- JSON [[key, job], …]
  n INTEGER NOT NULL,
  device TEXT,                          -- who plays it now (NULL: free)
  claimed_at INTEGER NOT NULL DEFAULT 0,
  results TEXT,                         -- JSON [[key, result], …] once played
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, cid)
);
CREATE TABLE lab_devices (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT NOT NULL,
  threads INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,      -- games played for the lab today… since it was first seen
  PRIMARY KEY (user_id, device)
);
ALTER TABLE lab_lease ADD COLUMN version TEXT NOT NULL DEFAULT '';
