// Remote control of the browser extensions by the admin.
//   POST /ext/heartbeat               extension → server, every 30 s: what it is doing; answers the admin's command
//                                      (public on api.weienwong.online, with the extension control key)
//   GET  /ext/clients                  admin: every extension that reported, with its state
//   POST /ext/clients/:id/command      admin: { action: "start" | "stop", url? }
//   DELETE /ext/clients/:id            admin: forget an extension (e.g. an old install)
// The admin routes are reachable only through the portal login (admin only, see its auth.js).
import crypto from "node:crypto";
import express from "express";
import { env } from "../config/env.js";
import { query } from "../db/pool.js";
import { listWebsites, ScrapeTypes } from "../db/websiteRepo.js";
import { lastTipicoList } from "../lines/tipicoList.js";
import { englishLogLine } from "../../../../extensions/tipico/diagnostics.mjs";

const KINDS = ["sportsbook", "tipico"];
const ONLINE_MS = 75_000; // two missed heartbeats (every 30 s) and a bit
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);

export async function ensureExtensionSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS ext_clients (
      client_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      version TEXT,
      ip TEXT,
      browser TEXT,
      running BOOLEAN NOT NULL DEFAULT false,
      url TEXT,
      summary TEXT,
      log JSONB NOT NULL DEFAULT '[]',
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      command JSONB,
      acked_command_id TEXT
    );
    ALTER TABLE ext_clients ADD COLUMN IF NOT EXISTS round_seen_at timestamptz DEFAULT now();
    CREATE TABLE IF NOT EXISTS tipico_outage (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      since_at timestamptz, reason text, active boolean NOT NULL DEFAULT false
    );
    INSERT INTO tipico_outage(singleton) VALUES(true) ON CONFLICT DO NOTHING`);
}

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const keyOk = (given) => Boolean(env.extensionControlKey) && crypto.timingSafeEqual(digest(given ?? ""), digest(env.extensionControlKey));

/** The main addresses the sportsbook extension may be started with: Settings rows scraped by the extension. */
async function sportsbookUrls() {
  return (await listWebsites()).filter((w) => Number(w.scrape_type) === ScrapeTypes.SCRAPE).map((w) => w.url);
}

/** Short "Windows NT 10.0 · Chrome/131" from the browser's user agent, so the admin can tell computers apart. */
function browserOf(ua = "") {
  return [ua.match(/\(([^;)]+)/)?.[1], ua.match(/Chrome\/\d+/)?.[0]].filter(Boolean).join(" · ").slice(0, 100);
}

function toClient(r, now) {
  return {
    clientId: r.client_id,
    kind: r.kind,
    version: r.version,
    ip: r.ip,
    browser: r.browser,
    running: r.running,
    url: r.url,
    summary: r.summary,
    log: r.kind === "tipico" ? r.log.map(englishLogLine) : r.log,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
    online: now - new Date(r.last_seen_at).getTime() < ONLINE_MS,
    command: r.command,
    commandDone: Boolean(r.command && r.command.id === r.acked_command_id)
  };
}

export function createExtensionRouter({ heartbeatOnly = false } = {}) {
  const router = express.Router();

  router.post("/heartbeat", async (req, res, next) => {
    try {
      if (!keyOk(req.get("x-extension-key"))) return res.status(401).json({ message: "Wrong or missing control key." });
      const b = req.body ?? {};
      if (typeof b.clientId !== "string" || !/^[0-9a-f-]{36}$/i.test(b.clientId) || !KINDS.includes(b.kind)) {
        return res.status(400).json({ message: "Send { clientId, kind, running, ... }." });
      }
      const log = Array.isArray(b.log) ? b.log.slice(0, 20).map((line) =>
        (b.kind === "tipico" ? englishLogLine(line) : String(line)).slice(0, 300)
      ) : [];
      // The last X-Forwarded-For entry is the one our nginx added (earlier ones are whatever the client sent).
      const ip = (req.get("x-forwarded-for") ?? req.socket.remoteAddress ?? "").split(",").at(-1).trim().slice(0, 64);
      const { rows } = await query(
        `INSERT INTO ext_clients (client_id, kind, version, ip, browser, running, url, summary, log, acked_command_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (client_id) DO UPDATE SET
           kind = EXCLUDED.kind, version = EXCLUDED.version, ip = EXCLUDED.ip, browser = EXCLUDED.browser,
           running = EXCLUDED.running, url = EXCLUDED.url, summary = EXCLUDED.summary, log = EXCLUDED.log,
           round_seen_at = CASE WHEN NOT ext_clients.running OR
             substring(EXCLUDED.summary FROM '^Last round ([^ ]+Z):') IS DISTINCT FROM
             substring(ext_clients.summary FROM '^Last round ([^ ]+Z):')
             THEN now() ELSE ext_clients.round_seen_at END,
           acked_command_id = EXCLUDED.acked_command_id, last_seen_at = now()
         RETURNING command, acked_command_id`,
        [
          b.clientId,
          b.kind,
          text(b.version, 20),
          ip,
          browserOf(req.get("user-agent")),
          Boolean(b.running),
          text(b.url, 500),
          text(b.summary, 500),
          JSON.stringify(log),
          text(b.ackedCommandId, 64)
        ]
      );
      const { command, acked_command_id: acked } = rows[0];
      res.json({ command: command && command.id !== acked ? command : null });
    } catch (error) {
      next(error);
    }
  });

  if (heartbeatOnly) return router;

  router.get("/clients", async (req, res, next) => {
    try {
      const { rows } = await query("SELECT * FROM ext_clients ORDER BY kind, last_seen_at DESC");
      const now = Date.now();
      res.json({ clients: rows.map((r) => toClient(r, now)), tipicoList:lastTipicoList(), sportsbookUrls: await sportsbookUrls(), now: new Date(now).toISOString() });
    } catch (error) {
      next(error);
    }
  });

  router.post("/clients/:id/command", async (req, res, next) => {
    try {
      const { action, url } = req.body ?? {};
      if (action !== "start" && action !== "stop") return res.status(400).json({ message: 'action must be "start" or "stop".' });
      const { rows } = await query("SELECT kind, url FROM ext_clients WHERE client_id = $1", [req.params.id]);
      if (!rows.length) return res.status(404).json({ message: "Unknown extension." });
      const command = { id: crypto.randomUUID(), action, at: new Date().toISOString() };
      if (action === "start" && rows[0].kind === "sportsbook") {
        // Only addresses from Settings: starting with any other (e.g. Stake's) sends pages the server refuses.
        const allowed = await sportsbookUrls();
        command.url = url || (allowed.includes(rows[0].url) ? rows[0].url : allowed[0]);
        if (!allowed.includes(command.url)) {
          return res.status(400).json({ message: `Use a main address from Settings: ${allowed.join(", ") || "(none yet)"}` });
        }
      }
      await query("UPDATE ext_clients SET command = $2 WHERE client_id = $1", [req.params.id, JSON.stringify(command)]);
      res.json({ command });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/clients/:id", async (req, res, next) => {
    try {
      await query("DELETE FROM ext_clients WHERE client_id = $1", [req.params.id]);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
