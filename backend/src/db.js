// SQLite through Node's built-in driver: one local file, no database server,
// nothing shared with any other project.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- One cycle = one feed's search, plus any follow-up requests for results past the first page.
CREATE TABLE IF NOT EXISTS cycles (
  id INTEGER PRIMARY KEY,
  feed_id TEXT NOT NULL,
  started_ms INTEGER NOT NULL,
  finished_ms INTEGER,
  requests INTEGER NOT NULL DEFAULT 0,
  unique_items INTEGER NOT NULL DEFAULT 0,
  total_by_filter INTEGER,
  complete INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS cycles_feed_time ON cycles(feed_id, started_ms);

-- Every HTTP request to BetBurger.
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY,
  cycle_id INTEGER NOT NULL,
  feed_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  sent_ms INTEGER NOT NULL,
  received_ms INTEGER,
  duration_ms INTEGER,
  http_status INTEGER,
  ok INTEGER NOT NULL,
  error TEXT,
  received INTEGER,
  new_in_cycle INTEGER,
  duplicates INTEGER,
  invalid INTEGER,
  total_by_filter INTEGER,
  total INTEGER,
  full_page INTEGER,
  bytes INTEGER,
  http_date TEXT
);
CREATE INDEX IF NOT EXISTS polls_feed_time ON polls(feed_id, sent_ms);
CREATE INDEX IF NOT EXISTS polls_time ON polls(sent_ms);

-- The exact response body (gzip), kept as evidence. Never the request: it holds the token.
CREATE TABLE IF NOT EXISTS raw_responses (poll_id INTEGER PRIMARY KEY, body_gz BLOB NOT NULL);

CREATE TABLE IF NOT EXISTS opportunities (
  key TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  bb_id TEXT NOT NULL,
  event_name TEXT,
  league TEXT,
  sport_id INTEGER,
  event_start_ms INTEGER,
  market_type INTEGER,
  market_param REAL,
  period INTEGER,
  market_label TEXT,
  target_bk INTEGER,
  target_odds REAL,
  reference_bk INTEGER,
  reference_odds REAL,
  reference_kind TEXT,
  percent_first REAL,
  percent_last REAL,
  percent_max REAL,
  bb_created_ms INTEGER,
  bb_updated_ms INTEGER,
  bb_updated_first_ms INTEGER,
  direct_link TEXT,
  snapshot TEXT,
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  first_poll_id INTEGER,
  seen_polls INTEGER NOT NULL DEFAULT 1,
  last_cycle_id INTEGER,
  gone_ms INTEGER,
  reappeared INTEGER NOT NULL DEFAULT 0,
  check_mismatch INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS opp_feed_open ON opportunities(feed_id, gone_ms);
CREATE INDEX IF NOT EXISTS opp_first_seen ON opportunities(first_seen_ms);
CREATE INDEX IF NOT EXISTS opp_last_seen ON opportunities(last_seen_ms);

CREATE TABLE IF NOT EXISTS opportunity_changes (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  percent REAL,
  target_odds REAL,
  reference_odds REAL
);
CREATE INDEX IF NOT EXISTS changes_key ON opportunity_changes(key, at_ms);

-- Manual checks: a person compares Pinnacle and Betano/Stoiximan on the websites.
CREATE TABLE IF NOT EXISTS spot_checks (
  id INTEGER PRIMARY KEY,
  created_ms INTEGER NOT NULL,
  checked_ms INTEGER NOT NULL,
  mode TEXT,
  sport TEXT,
  event TEXT,
  market TEXT,
  pinnacle_odds REAL NOT NULL,
  pinnacle_other_odds TEXT NOT NULL,
  soft_bookmaker TEXT,
  soft_odds REAL NOT NULL,
  fair_odds REAL,
  margin_pct REAL,
  expected TEXT NOT NULL,
  found TEXT NOT NULL,
  opportunity_key TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS events_log (
  id INTEGER PRIMARY KEY,
  at_ms INTEGER NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_time ON events_log(at_ms);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  if (file !== ':memory:') {
    try { fs.chmodSync(file, 0o600); } catch { /* not fatal */ }
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
