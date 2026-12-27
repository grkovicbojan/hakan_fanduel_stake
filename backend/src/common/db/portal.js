import pg from 'pg';

// Preserve BetBurger's numeric counters without changing the collector pool's type parsers.
const portalTypes = new pg.TypeOverrides();
portalTypes.setTypeParser(pg.types.builtins.INT8, Number);

const SCHEMA = `
-- Site users (the admin is in .env, not here). pages: which parts of the site the user may open.
CREATE TABLE IF NOT EXISTS users (
  name TEXT PRIMARY KEY,
  password_hash TEXT,
  pages TEXT[] NOT NULL DEFAULT '{}',
  created_ms BIGINT NOT NULL,
  updated_ms BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS portal_sessions (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  account TEXT NOT NULL,
  is_admin BOOLEAN NOT NULL,
  agent TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS portal_sessions_account ON portal_sessions(account, is_admin);
CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON portal_sessions(expires_at);

-- The administrator is configured separately, never a row in users.
CREATE TABLE IF NOT EXISTS account_telegram (
  user_name TEXT UNIQUE REFERENCES users(name) ON DELETE CASCADE,
  admin_name TEXT UNIQUE,
  CHECK (num_nonnulls(user_name, admin_name) = 1),
  sealed_token BYTEA NOT NULL,
  chat_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  events TEXT[] NOT NULL DEFAULT '{}'
);
ALTER TABLE account_telegram ADD COLUMN IF NOT EXISTS minimum float8 NOT NULL DEFAULT 2;
ALTER TABLE account_telegram ADD COLUMN IF NOT EXISTS margin float8 NOT NULL DEFAULT 7;
ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_telegram boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_push boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS allow_whatsapp boolean NOT NULL DEFAULT false;
ALTER TABLE account_telegram ADD COLUMN IF NOT EXISTS revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE account_telegram ADD COLUMN IF NOT EXISTS routing jsonb;
ALTER TABLE account_telegram ADD COLUMN IF NOT EXISTS value_rules jsonb;

CREATE TABLE IF NOT EXISTS whatsapp_drafts (
  id uuid PRIMARY KEY, owner text NOT NULL, settings jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notification_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
  project text, channel text NOT NULL, destination text NOT NULL, category text NOT NULL,
  subject text, status text NOT NULL, reason text, retry_of bigint,
  revision uuid, retry_text text, retry_until timestamptz, claimed boolean NOT NULL DEFAULT false
);
ALTER TABLE notification_history ADD COLUMN IF NOT EXISTS value_snapshot text;
ALTER TABLE notification_history ADD COLUMN IF NOT EXISTS value_key text;
ALTER TABLE notification_history ADD COLUMN IF NOT EXISTS value_amount float8;
CREATE INDEX IF NOT EXISTS telegram_value_last ON notification_history(value_key,id DESC)
  WHERE status='Accepted' AND value_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_by_time ON notification_history(at);
CREATE INDEX IF NOT EXISTS notifications_with_retries ON notification_history(retry_until) WHERE retry_text IS NOT NULL;
CREATE TABLE IF NOT EXISTS premium_access (
  user_name TEXT PRIMARY KEY REFERENCES users(name) ON DELETE CASCADE
);
`;

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

// A pool whose connections all use `schema`; the tables are created if missing.
export async function openDb(url, schema = 'public') {
  if (!url) throw new Error('DATABASE_URL is not set. Add it to .env.');
  if (!SCHEMA_NAME.test(schema)) throw new Error(`Bad schema name: ${schema}`);
  const pool = new pg.Pool({ connectionString: url, types: portalTypes, max: 5, options: `-c search_path=${schema}` });
  // An idle connection that breaks must not crash the process; the next query reconnects.
  pool.on('error', e => console.error(`PostgreSQL connection error: ${e.message}`));
  await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await pool.query(SCHEMA);
  return pool;
}

export const all = async (db, sql, params = []) => (await db.query(sql, params)).rows;
export const one = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];

// "$1, $2, … $n" for long INSERT statements.
export const placeholders = n => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ');

export async function tx(db, fn) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
