import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const backend = fileURLToPath(new URL("../../../", import.meta.url));
// Existing deployments can keep the collector credentials in a separate
// private file. Never import the old site's login or portal DB settings.
const file = path.join(backend, ".env.collectors");
if (existsSync(file)) {
  const options = parseEnv(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(options)) {
    if (/^(?:DB_(?:HOST|PORT|NAME|USER|PASSWORD)|BACKEND_(?:HOST|PORT)|CTHREAD_COUNT|DISABLE_ODDS_10M_DEADLINE|STAKE_ODDS_(?:API_KEY|DATA_BASE)|TIPICO_COLLECTOR_KEY|EXTENSION_CONTROL_KEY|LOG_(?:DIR|KEEP_DAYS)|P2_[A-Z_]+)$/.test(key)) {
      process.env[key] ??= value;
    }
  }
}

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

const toBool = (value, fallback = false) => {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
};

export const env = {
  // The separate listener on this port accepts extension traffic only.
  backendHost: process.env.BACKEND_HOST || "127.0.0.1",
  backendPort: toInt(process.env.BACKEND_PORT, 4000),
  cthreadCount: toInt(process.env.CTHREAD_COUNT, 4),
  dbHost: process.env.DB_HOST || "127.0.0.1",
  dbPort: toInt(process.env.DB_PORT, 5432),
  dbName: process.env.DB_NAME || "sportbet",
  dbUser: process.env.DB_USER || "postgres",
  dbPassword: process.env.DB_PASSWORD || "postgres",
  /** Used for Stake API sites that have no key of their own in Settings. */
  stakeOddsApiKey: process.env.STAKE_ODDS_API_KEY || "",
  /** Secret the Tipico collector extension sends with its data (POST /lines/collect). Empty = collecting is off. */
  tipicoCollectorKey: process.env.TIPICO_COLLECTOR_KEY || "",
  /** Secret every extension sends to ask for the admin's start/stop commands (POST /ext/heartbeat). Empty = off. */
  extensionControlKey: process.env.EXTENSION_CONTROL_KEY || "",
  /** When true, compared_infos queries for the dashboard / WebSocket omit the “last 10 minutes” filter. */
  disableOdds10mDeadline: toBool(process.env.DISABLE_ODDS_10M_DEADLINE, false),
  /** Directory for the daily `app-*.log` files (default: backend/logs), and how many days to keep. */
  logDir: process.env.LOG_DIR?.trim()
    ? path.resolve(process.env.LOG_DIR)
    : path.resolve(backend, "logs"),
  logKeepDays: toInt(process.env.LOG_KEEP_DAYS, 14)
};
