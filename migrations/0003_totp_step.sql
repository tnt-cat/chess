-- The last time step of the authenticator app that was accepted: a code seen by someone else cannot be used again.
ALTER TABLE users ADD COLUMN totp_step INTEGER NOT NULL DEFAULT 0;
