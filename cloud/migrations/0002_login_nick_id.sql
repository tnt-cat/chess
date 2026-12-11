-- Owner, 2026-12-11: sign in with a private login; the public, unique nick is set later; every account has a
-- random 8-digit id that the user cannot change (the owner may set his own). Old accounts: their nick becomes
-- the login (the browser derived the password key from it, so passwords keep working), the nick is empty.
ALTER TABLE users RENAME COLUMN nick TO login;
ALTER TABLE users RENAME COLUMN nick_key TO login_key;
ALTER TABLE users ADD COLUMN nick TEXT;
ALTER TABLE users ADD COLUMN nick_key TEXT;            -- lower case, unique when set
ALTER TABLE users ADD COLUMN public_id INTEGER;        -- shown to people, for finding friends
UPDATE users SET public_id = 10000000 + abs(random()) % 90000000;
CREATE UNIQUE INDEX users_nick ON users(nick_key);
CREATE UNIQUE INDEX users_public_id ON users(public_id);
