import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";

const stamp = () => new Date().toISOString();

const logDir = env.logDir;
// One file per day (app-YYYY-MM-DD.log); files older than this are deleted.
const KEEP_DAYS = env.logKeepDays;
fs.mkdirSync(logDir, { recursive: true });

let currentDay = "";

function appLogFilePath() {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== currentDay) {
    currentDay = day;
    pruneOldLogs();
  }
  return path.join(logDir, `app-${day}.log`);
}

function pruneOldLogs() {
  try {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const name of fs.readdirSync(logDir)) {
      const day = name.match(/^app-(\d{4}-\d{2}-\d{2})\.log$/)?.[1];
      if (day && day < cutoff) fs.rmSync(path.join(logDir, name), { force: true });
    }
  } catch (err) {
    console.error(`[logger] could not delete old log files: ${err.message}`);
  }
}

/** Avoid multi-megabyte lines in the log file or console when meta embeds HTML. */
function formatMeta(meta, maxString = 800) {
  if (meta == null || meta === "") return "";
  if (typeof meta !== "object") return String(meta);
  try {
    return JSON.stringify(meta, (_k, value) => {
      if (typeof value === "string" && value.length > maxString) {
        return `[string ${value.length} chars, truncated for log]`;
      }
      return value;
    });
  } catch {
    return String(meta);
  }
}

function appendAppLine(line) {
  try {
    fs.appendFileSync(appLogFilePath(), line + "\n", "utf8");
  } catch (err) {
    console.error(`[logger] failed to append log file: ${err.message}`);
  }
}

function emit(level, consoleFn, message, meta) {
  const suffix = formatMeta(meta);
  const line = `[${stamp()}] [${level}] ${message}${suffix ? ` ${suffix}` : ""}`;
  consoleFn(line);
  appendAppLine(line);
}

export const logger = {
  info(message, meta) {
    emit("INFO", console.log, message, meta);
  },
  warn(message, meta) {
    emit("WARN", console.warn, message, meta);
  },
  error(message, meta) {
    emit("ERROR", console.error, message, meta);
  }
};
