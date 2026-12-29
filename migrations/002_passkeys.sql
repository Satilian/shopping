BEGIN;

CREATE TABLE IF NOT EXISTS app_passkeys (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS app_passkeys_user_idx ON app_passkeys (user_id);

CREATE TABLE IF NOT EXISTS app_passkey_challenges (
  challenge text PRIMARY KEY,
  user_id uuid REFERENCES app_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS app_passkey_challenges_expiry_idx ON app_passkey_challenges (expires_at);

COMMIT;
