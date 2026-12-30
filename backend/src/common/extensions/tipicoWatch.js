import webpush from "web-push";
import { pool } from "../db/pool.js";
import { logger } from "../lib/logger.js";
import { PHASE2 } from "../../../../shared/projects.mjs";

const limit = 10 * 60000;
const offline = 75000;
const enabled = c => c.running && !(c.command?.action === "stop" && c.command.id !== c.acked_command_id);

// Use server arrival times. A changing "Now" stage or a repeated heartbeat
// must not make a stuck round appear to be progressing.
export function collectionIssue(clients, now) {
  const running = clients.filter(enabled);
  if (!running.length) return null;
  const recent = running.filter(c => now - c.last_seen_at < offline);
  if (!recent.length && clients.some(c => !enabled(c) && now - c.last_seen_at < offline)) return null;
  if (!recent.length) return { reason:"No heartbeat from the Tipico extension.", since:running[0].last_seen_at };
  let issue;
  for (const c of recent) {
    const last = c.round_seen_at ?? c.first_seen_at;
    const summary = (c.summary || "").split(" · Now:")[0];
    const match = summary.match(/^Last round \S+Z: (\d+) of (\d+) games, (\d+) prices, (\d+) errors/);
    if (now - last >= limit || !match) {
      issue ??= { reason:"No completed Tipico collection round.", since:last };
    } else if (summary.includes("NBA list: Unavailable")) {
      issue = { reason:"NBA list unreadable. No eligible saved games.", since:last };
    } else if (/\b[1-9]\d* saved games?\b/.test(summary)) {
      issue = { reason:"NBA list incomplete. Rechecking saved fixtures.", since:last };
    } else if (+match[4] && !+match[3]) {
      issue = { reason:"Tipico collection failed. No new prices received.", since:last };
    } else {
      // A healthy live-only slate or unpublished players are not outages.
      return null;
    }
  }
  return issue;
}

export async function checkCollector(now = new Date()) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const { rows:[old] } = await db.query("SELECT * FROM tipico_outage WHERE singleton FOR UPDATE");
    const { rows } = await db.query(`SELECT running,summary,first_seen_at,round_seen_at,last_seen_at,command,acked_command_id
      FROM ext_clients WHERE kind='tipico' ORDER BY last_seen_at DESC`);
    const failure = collectionIssue(rows, now);
    const since = failure ? old.since_at ?? failure.since : null;
    const active = !!failure && now - since >= limit;
    const reason = failure?.reason ?? null;
    if (reason !== old.reason || active !== old.active) {
      await db.query("UPDATE tipico_outage SET since_at=$1,reason=$2,active=$3 WHERE singleton", [since,reason,active]);
    }
    await db.query("COMMIT");
    // Only the process that claimed the transition may send the notification.
    const recovered = old.active && !active && rows.some(c => enabled(c) && now - c.last_seen_at < offline);
    return { notice:active ? { reason, since } : null, changed:(!old.active && active) || recovered };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

// These are operational notifications, not Value alerts. Never use a group,
// a customer account or a subscription belonging to an expired session.
export async function notifyAdmin(notice, { admin, keys, pushDevices, history },
  send = webpush.sendNotification.bind(webpush)) {
  // On restart the Phase 2 worker may still be loading its existing keys.
  if (!keys) keys = (await pool.query("SELECT value FROM p2_config WHERE key='vapid'")).rows[0]?.value;
  if (!keys) return;
  const { rows } = await pool.query("SELECT * FROM p2_push WHERE account=$1", [admin]);
  if (!rows.length) return;
  const allowed = await pushDevices(rows);
  const title = notice ? "Tipico collector warning" : "Tipico collection restored";
  const body = notice ? notice.reason + " Check Extensions." : "A new collection round completed successfully.";
  const payload = JSON.stringify({ type:"tipicoHealth", title, body, tag:"tipico-collector" });
  await Promise.all(rows.filter(d => allowed.has(d.endpoint)).map(async d => {
    try {
      await history.track({ channel:"Push", project:PHASE2, destination:admin, category:"tipicoHealth", subject:title },
        () => send(d.subscription, payload, { TTL:120, timeout:10000, urgency:"high",
          vapidDetails:{ ...keys, subject:process.env.P2_PUSH_SUBJECT || "https://sport.weienwong.online" } }));
    } catch (error) {
      if ([404,410].includes(error.statusCode)) {
        await pool.query("DELETE FROM p2_push WHERE endpoint=$1 AND account=$2 AND session_id IS NOT DISTINCT FROM $3",
          [d.endpoint,admin,d.session_id]);
      } else logger.warn("Tipico admin push failed", { status:error.statusCode ?? "unavailable" });
    }
  }));
}

export function collectorWatch(options) {
  let notice = null, pending = null, timer;
  const tick = () => {
    if (pending) return;
    pending = checkCollector().then(async status => {
      notice = status.notice;
      if (status.changed) {
        logger.info(notice ? "Tipico collector warning" : "Tipico collector recovered", notice);
        await notifyAdmin(notice, options());
      }
    }).catch(error => logger.warn("Could not check Tipico collector health", { code:error.code ?? "unknown" })).finally(() => { pending = null; });
  };
  return {
    notice:() => notice,
    start() { tick(); timer = setInterval(tick, 30000); },
    async stop() { clearInterval(timer); await pending; }
  };
}
