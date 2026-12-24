import { deliveryFor, recipientProfiles } from "./personal.js";
import webpush from "web-push";
import { pool } from "../../common/db/pool.js";
import { logger } from "../../common/lib/logger.js";

export const categories = {
  movement: "FanDuel main line moved",
  publication: "First FanDuel main line",
  fdodds: "FanDuel main odds changed",
  identical: "New qualifying same line",
  favorite: "Favorite changed",
  watch: "Watchlist player changed",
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
    r.game + (r.details ? " · Player markets" : " · Player Points"),
    r.status,
    r.details?.slice(0,6).map(quote=>quote.name+": "+fixed(quote.old)+" → "+(quote.odds==null ? "withdrawn" : fixed(quote.odds))).join("\n"),
    r.details?.length>6 && (r.details.length-6)+" more changes in History",
    r.over!=null || r.under!=null ? r.previous != null ? `FanDuel ${r.previous} → ${r.fdLine} (${r.fdLine > r.previous ? "+" : ""}${r.fdLine - r.previous}) · Over ${fixed(r.over)} / Under ${fixed(r.under)}`
      : `FanDuel ${r.fdLine} · Over ${fixed(r.over)} / Under ${fixed(r.under)}`
      : [r.side, r.fdLine != null && `FanDuel ${r.kind === "alt" ? "ALT " : ""}${r.fdLine} @ ${fixed(r.fdOdds)}`,
        r.tpLine != null && `Tipico ${r.tpLine} @ ${fixed(r.tpOdds)}`].filter(Boolean).join(" · "),
    r.oldOver!=null && `Previous: Over ${fixed(r.oldOver)} / Under ${fixed(r.oldUnder)}`,
    r.value!=null && r.ev==null && `Indicative value ${r.value.toFixed(2)}% · Settlement not verified`,
    r.fair && `${r.model ? "Model estimate" : "Adjusted"} ${fixed(r.fair)}${r.ev == null ? "" : " · EV " + r.ev.toFixed(2) + "%"}`,
    new Date(at).toISOString()
  ].filter(Boolean).join("\n");
  return { title, body, text: [title, body, r.fdUrl, r.tpUrl].filter(Boolean).join("\n") };
}

export async function telegram(channel, text, file, send = fetch) {
  const cfg = telegramConfig(channel);
  if (!cfg) throw Error("Telegram is not configured");
  return sendTelegram(cfg, text, file, send);
}

export async function sendTelegram(cfg, text, file, send = fetch) {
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
  // A transport exception can contain the URL, which includes the bot token.
  let status;
  try {
    const response = await send("https://api.telegram.org/bot" + cfg.token + "/" + method, {
      method: "POST", body: data, signal: AbortSignal.timeout(file ? 60000 : 10000), redirect: "error"
    });
    status = response.status;
    if (response.ok && (await response.json()).ok) return;
  } catch { /* Never expose an upstream error or response body. */ }
  const reason = {
    400: "Check the chat ID and start the bot in Telegram first.",
    401: "Check the bot token.", 404: "Check the bot token.",
    403: "The bot cannot send to this chat. Check its permissions.",
    429: "Too many requests. Try again later."
  }[status] || "Check the bot and try again.";
  throw Object.assign(new Error("Telegram delivery failed. " + reason), { statusCode: status });
}

export async function dispatch(event, keys, sendPush = webpush.sendNotification.bind(webpush), checkAccess = async () => new Set(), bots) {
  const { row, type, account } = event;
  const expired = () => (row.start && +new Date(row.start) <= Date.now()) || row.expires <= Date.now();
  if (expired()) return;
  const profiles = await recipientProfiles(event);
  const deliveries = [];
  // Account-specific actions never go to a group.
  if (!account && !row.model && type !== "restored") {
    const seen = new Set();
    const configured = destinations();
    const personalPremium = configured.includes("premium") && bots && (await bots.settings("~premium")).hasToken;
    for (const channel of configured) {
      const cfg = telegramConfig(channel);
      if (channel==="premium" && personalPremium) continue;
      const chosen = deliveryFor(event,cfg.events,{},channel==="premium");
      if (!chosen || seen.has(cfg.token+":"+cfg.chat) || expired()) continue;
      seen.add(cfg.token + ":" + cfg.chat);
      deliveries.push(sendTelegram(cfg, message(chosen).text));
    }
    if (bots) deliveries.push(bots.broadcast(event, profiles, seen, expired));
  }
  // Start observing these promises before waiting for the push subscription query.
  const telegramDone = Promise.allSettled(deliveries);
  const pushes = [];
  const { rows } = await pool.query(
    "SELECT * FROM p2_push WHERE $1::text IS NULL OR account=$1", [account ?? null]);
  let permitted = new Set();
  if (rows.length) {
    try {
      permitted = await checkAccess(rows);
    } catch {
      logger.warn("Phase 2 push skipped: could not verify access");
    }
  }
  for (const sub of rows) {
    if (!permitted.has(sub.endpoint)) continue;
    if (expired()) break;
    const ttl = Math.min(60, row.start ? Math.floor((+new Date(row.start) - Date.now()) / 1000) : 60);
    if (ttl < 1) break;
    const chosen = deliveryFor(event,sub.categories,profiles.get(sub.account));
    if (!chosen) continue;
    const {title,body}=message(chosen);
    const payload = JSON.stringify({ title, body, start: row.start, player: row.player, type:chosen.type });
    pushes.push(sendPush(sub.subscription, payload, {
      vapidDetails: { ...keys, subject: process.env.P2_PUSH_SUBJECT || "https://sport.weienwong.online" },
      TTL: ttl, urgency: "high", timeout: 10000
    }).catch(async error => {
      if ([404, 410].includes(error.statusCode)) await pool.query("DELETE FROM p2_push WHERE endpoint=$1", [sub.endpoint]);
      else throw error;
    }));
  }
  const results = await Promise.all([telegramDone, Promise.allSettled(pushes)]);
  for (const r of results.flat()) if (r.status === "rejected") {
    logger.warn("Phase 2 notification failed", { type, status: r.reason?.statusCode ?? "unavailable" });
  }
}
