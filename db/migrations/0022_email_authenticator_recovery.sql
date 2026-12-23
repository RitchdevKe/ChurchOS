ALTER TABLE users ADD COLUMN mfa_recovery_sent_at timestamptz;
ALTER TABLE sessions ADD COLUMN mfa_recovery_token_hash text, ADD COLUMN mfa_recovery_expires_at timestamptz;
