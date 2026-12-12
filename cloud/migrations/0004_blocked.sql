-- Owner, 2026-12-12: the admin panel blocks accounts. A blocked account cannot sign in, its sessions are ended,
-- its nick stays taken (nobody can pose as it), nobody finds it.
ALTER TABLE users ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
