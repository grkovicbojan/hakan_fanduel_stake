import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootEnvPath = path.resolve(__dirname, "../../../.env");

dotenv.config({ path: rootEnvPath });

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

const toBool = (value, fallback = false) => {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
};

export const env = {
  // 127.0.0.1: reached only through nginx (the extension) and the BetBurger server (the pages, behind its login).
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
    : path.resolve(__dirname, "../../logs"),
  logKeepDays: toInt(process.env.LOG_KEEP_DAYS, 14)
};
