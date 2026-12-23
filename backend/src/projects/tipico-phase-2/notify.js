import webpush from "web-push";
import { pool } from "../../common/db/pool.js";
import { logger } from "../../common/lib/logger.js";

export const categories = {
  movement: "FanDuel main line moved",
  new: "New comparison",
  odds: "Odds changed",
  line: "Comparison line changed",
  alt: "FanDuel ALT available",
  restored: "Hidden result restored"
};
const channels = ["internal", "premium"];
export function telegramConfig(channel, config = process.env) {
  if (!channels.includes(channel)) return null;
  const prefix = "P2_" + channel.toUpperCase();
  const token = config[prefix + "_BOT_TOKEN"], chat = config[prefix + "_CHAT_ID"];
  if (!token || !chat) return null;
  const events = (config[prefix + "_EVENTS"] ?? "").split(",").map(s => s.trim()).filter(k => Object.hasOwn(categories, k));
  return { token, chat, events };
}
export function destinations() {
  return channels.filter(channel => telegramConfig(channel));
}

export function validSubscription(sub) {
  try {
    const u = new URL(sub.endpoint);
    const allowed = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
    return u.protocol === "https:" && !u.port && !u.username && !u.password &&
      (allowed.includes(u.hostname) || u.hostname.endsWith(".push.apple.com") || u.hostname.endsWith(".notify.windows.com")) &&
      sub.endpoint.length < 2000 && /^[A-Za-z0-9_-]{87}$/.test(sub.keys.p256dh) && /^[A-Za-z0-9_-]{22}$/.test(sub.keys.auth);
  } catch { return false; }
}
export async function pushKeys() {
  await pool.query("INSERT INTO p2_config VALUES ('vapid',$1) ON CONFLICT DO NOTHING", [webpush.generateVAPIDKeys()]);
  return (await pool.query("SELECT value FROM p2_config WHERE key='vapid'")).rows[0].value;
}

const fixed = n => n == null ? "–" : n.toFixed(4);
export function message({ type, row: r, at }) {
  const title = (categories[type] ?? "Player Points") + " · " + r.player;
  const body = [
    r.game + " · Player Points",
    r.previous != null ? `FanDuel ${r.previous} → ${r.fdLine} (${r.fdLine > r.previous ? "+" : ""}${r.fdLine - r.previous}) · Over ${fixed(r.over)} / Under ${fixed(r.under)}`
      : [r.side, r.fdLine != null && `FanDuel ${r.kind === "alt" ? "ALT " : ""}${r.fdLine} @ ${fixed(r.fdOdds)}`,
        r.tpLine != null && `Tipico ${r.tpLine} @ ${fixed(r.tpOdds)}`].filter(Boolean).join(" · "),
    r.fair && `${r.model ? "Model estimate" : "Adjusted"} ${fixed(r.fair)}${r.ev == null ? "" : " · EV " + r.ev.toFixed(2) + "%"}`,
    new Date(at).toISOString()
  ].filter(Boolean).join("\n");
  return { title, body, text: [title, body, r.fdUrl, r.tpUrl].filter(Boolean).join("\n") };
}

export async function telegram(channel, text, file, send = fetch) {
  const cfg = telegramConfig(channel);
  if (!cfg) throw Error("Telegram is not configured");
  const data = new FormData();
  data.set("chat_id", cfg.chat);
  if (file) {
    data.set("caption", text.slice(0, 1000));
    data.set("document", new Blob([file.original], { type: file.mime }), file.id + "." + file.ext);
  } else {
    data.set("text", text.slice(0, 4000));
    data.set("disable_web_page_preview", "true");
  }
  const method = file ? "sendDocument" : "sendMessage";
  const response = await send("https://api.telegram.org/bot" + cfg.token + "/" + method, {
    method: "POST", body: data, signal: AbortSignal.timeout(file ? 60000 : 10000), redirect: "error"
  });
  if (!response.ok || !(await response.json()).ok) throw Error("Telegram delivery failed");
}

export async function dispatch(event, keys, sendPush = webpush.sendNotification.bind(webpush), checkAccess = async () => new Set()) {
  const { row, type, account } = event;
  const expired = () => (row.start && +new Date(row.start) <= Date.now()) || row.expires <= Date.now();
  if (expired()) return;
  const { title, body, text } = message(event);
  const deliveries = [];
  // Account-specific actions never go to a group.
  if (!account && !row.model) for (const channel of destinations()) {
    if (telegramConfig(channel).events.includes(type)) deliveries.push(telegram(channel, text));
  }
  const { rows } = await pool.query(
    "SELECT * FROM p2_push WHERE $1=ANY(categories) AND ($2::text IS NULL OR account=$2)", [type, account ?? null]);
  let permitted = new Set();
  if (rows.length) {
    try {
      permitted = await checkAccess([...new Set(rows.map(r => r.account))]);
    } catch {
      logger.warn("Phase 2 push skipped: could not verify access");
    }
  }
  for (const sub of rows) {
    if (!permitted.has(sub.account)) continue;
    if (expired()) break;
    const ttl = Math.min(60, row.start ? Math.floor((+new Date(row.start) - Date.now()) / 1000) : 60);
    if (ttl < 1) break;
    const payload = JSON.stringify({ title, body, start: row.start, player: row.player, type });
    deliveries.push(sendPush(sub.subscription, payload, {
      vapidDetails: { ...keys, subject: process.env.P2_PUSH_SUBJECT || "https://sport.weienwong.online" },
      TTL: ttl, urgency: "high", timeout: 10000
    }).catch(async error => {
      if ([404, 410].includes(error.statusCode)) await pool.query("DELETE FROM p2_push WHERE endpoint=$1", [sub.endpoint]);
      else throw error;
    }));
  }
  for (const r of await Promise.allSettled(deliveries)) if (r.status === "rejected") {
    logger.warn("Phase 2 notification failed", { type, status: r.reason?.statusCode ?? "unavailable" });
  }
}
