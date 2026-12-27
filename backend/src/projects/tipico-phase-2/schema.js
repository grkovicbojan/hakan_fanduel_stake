export const schema = `
CREATE TABLE IF NOT EXISTS p2_games (
  game_id text PRIMARY KEY, monitored boolean NOT NULL DEFAULT true, starts timestamptz, live_at timestamptz
);
ALTER TABLE p2_games ADD COLUMN IF NOT EXISTS pre_until timestamptz;
CREATE TABLE IF NOT EXISTS p2_profiles (player_key text PRIMARY KEY, url text);
CREATE TABLE IF NOT EXISTS p2_preferences (
  account text PRIMARY KEY, margin float8 NOT NULL DEFAULT 7, minimum float8 NOT NULL DEFAULT 2
);
CREATE TABLE IF NOT EXISTS p2_favorites (
  account text NOT NULL, bet text NOT NULL, snapshot jsonb NOT NULL, added_at timestamptz NOT NULL DEFAULT now(),
  alerts boolean NOT NULL DEFAULT false, threshold float8, PRIMARY KEY(account,bet)
);
CREATE TABLE IF NOT EXISTS p2_watch (
  account text NOT NULL, player_key text NOT NULL, player text NOT NULL, added_at timestamptz NOT NULL DEFAULT now(),
  alerts boolean NOT NULL DEFAULT false, PRIMARY KEY(account, player_key)
);
ALTER TABLE p2_watch ADD COLUMN IF NOT EXISTS markets text[] NOT NULL DEFAULT '{main}';
CREATE INDEX IF NOT EXISTS p2_odds_player ON line_odds_history(game_id,player_key,at,id)
  WHERE book='fanduel' AND market='points' AND source='main';
CREATE INDEX IF NOT EXISTS p2_odds_latest ON line_odds_history(book,at DESC)
  WHERE market='points' AND source='main' AND event='change';
CREATE INDEX IF NOT EXISTS p2_lines_latest ON line_mainline_history(book,at DESC)
  WHERE market='points';
CREATE TABLE IF NOT EXISTS p2_results (
  key text PRIMARY KEY, data jsonb NOT NULL, first_at timestamptz NOT NULL,
  changed_at timestamptz NOT NULL, available_at timestamptz NOT NULL, active boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS p2_active ON p2_results(active) WHERE active;
CREATE TABLE IF NOT EXISTS p2_hidden (
  account text NOT NULL, key text REFERENCES p2_results(key), PRIMARY KEY(account,key)
);
CREATE TABLE IF NOT EXISTS p2_hidden_players (
  account text NOT NULL, player_key text NOT NULL, player text NOT NULL, hidden_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account,player_key)
);
CREATE TABLE IF NOT EXISTS p2_estimates (
  id bigserial PRIMARY KEY, key text NOT NULL, prediction jsonb NOT NULL, predicted_at timestamptz NOT NULL,
  actual_odds float8, actual_fair float8, resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS p2_estimate_player ON p2_estimates((prediction->>'fdGame'),(prediction->>'playerKey'),predicted_at);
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
