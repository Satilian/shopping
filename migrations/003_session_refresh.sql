BEGIN;

ALTER TABLE app_sessions
  ADD COLUMN IF NOT EXISTS refresh_token_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS previous_refresh_token_hash text,
  ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS app_sessions_previous_refresh_idx ON app_sessions (previous_refresh_token_hash);

COMMIT;
