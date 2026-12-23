export const schema = `
CREATE TABLE IF NOT EXISTS p2_games (
  game_id text PRIMARY KEY, monitored boolean NOT NULL DEFAULT true, starts timestamptz, live_at timestamptz
);
CREATE TABLE IF NOT EXISTS p2_results (
  key text PRIMARY KEY, data jsonb NOT NULL, first_at timestamptz NOT NULL,
  changed_at timestamptz NOT NULL, available_at timestamptz NOT NULL, active boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS p2_active ON p2_results(active) WHERE active;
CREATE TABLE IF NOT EXISTS p2_hidden (
  account text NOT NULL, key text REFERENCES p2_results(key), PRIMARY KEY(account,key)
);
CREATE TABLE IF NOT EXISTS p2_estimates (
  id bigserial PRIMARY KEY, key text NOT NULL, prediction jsonb NOT NULL, predicted_at timestamptz NOT NULL,
  actual_odds float8, actual_fair float8, resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS p2_pending ON p2_estimates(key) WHERE resolved_at IS NULL;
CREATE TABLE IF NOT EXISTS p2_config (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS p2_push (
  endpoint text PRIMARY KEY, account text NOT NULL, subscription jsonb NOT NULL, categories text[] NOT NULL
);
ALTER TABLE p2_push ADD COLUMN IF NOT EXISTS session_id UUID;
CREATE TABLE IF NOT EXISTS p2_media (
  id uuid PRIMARY KEY, account text NOT NULL, snapshot jsonb NOT NULL, captured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), mime text NOT NULL, scene text NOT NULL,
  size integer NOT NULL, original bytea NOT NULL DEFAULT '', sha256 text
);
CREATE INDEX IF NOT EXISTS p2_media_owner ON p2_media(account,created_at);
CREATE TABLE IF NOT EXISTS p2_media_chunks (
  media_id uuid NOT NULL REFERENCES p2_media(id) ON DELETE CASCADE,
  byte_offset integer NOT NULL CHECK (byte_offset >= 0),
  bytes bytea NOT NULL CHECK (octet_length(bytes) > 0),
  PRIMARY KEY(media_id,byte_offset)
);
`;
