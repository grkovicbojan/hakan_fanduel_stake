import { deliveryFor, recipientProfiles } from "./personal.js";
import { historyForBatch } from './alertHistory.js';
import { presentAlert } from './telegramPresentation.js';
import { germanTime } from "./telegramTime.js";
import { PHASE2 } from '../../../../shared/projects.mjs';
import webpush from "web-push";
import { pool } from "../../common/db/pool.js";
import { logger } from "../../common/lib/logger.js";

import { phase2Events } from '../../../../shared/notificationRules.mjs';
import { destinations, telegramConfig, sendTelegram } from '../../common/telegram.js';
export const categories = {...phase2Events, forecast:'New qualifying estimate'};
export { destinations, telegramConfig, sendTelegram, telegram } from '../../common/telegram.js';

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
    r.model && (r.model.derived ? "Derived from ALT Over" : "Estimated from milestones"),
    r.details?.slice(0,6).map(quote=>quote.name+": "+fixed(quote.old)+" → "+(quote.odds==null ? "withdrawn" : fixed(quote.odds))).join("\n"),
    r.details?.length>6 && (r.details.length-6)+" more changes in History",
    r.over!=null || r.under!=null ? r.previous != null ? `FanDuel ${r.previous} → ${r.fdLine} (${r.fdLine > r.previous ? "+" : ""}${r.fdLine - r.previous}) · Over ${fixed(r.over)} / Under ${fixed(r.under)}`
      : `FanDuel ${r.fdLine} · Over ${fixed(r.over)} / Under ${fixed(r.under)}`
      : [r.side, r.fdLine != null && !r.model && `FanDuel ${r.kind === "alt" ? "ALT " : ""}${r.fdLine} @ ${fixed(r.fdOdds)}`,
        r.tpLine != null && `Tipico ${r.tpLine} @ ${fixed(r.tpOdds)}`].filter(Boolean).join(" · "),
    r.oldOver!=null && `Previous: Over ${fixed(r.oldOver)} / Under ${fixed(r.oldUnder)}`,
    r.value!=null && r.ev==null && `Value ${r.value.toFixed(2)}%`,
    r.fair && `${r.model ? "Fair" : "Adjusted"} ${fixed(r.fair)}${r.ev == null ? "" : " · EV " + r.ev.toFixed(2) + "%"}`
  ].filter(Boolean).join("\n");
  const text = [title,body,germanTime(at).stamp,r.fdUrl,r.tpUrl].filter(Boolean).join("\n");
  return { title, body:body+"\n"+new Date(at).toISOString(), text };
}

export async function dispatch(event, keys, sendPush = webpush.sendNotification.bind(webpush), checkAccess = async () => new Set(), bots) {
  const { row, type, account } = event;
  const expired = () => (row.start && +new Date(row.start) <= Date.now()) || row.expires <= Date.now();
  if (expired()) return;
  const profiles = await recipientProfiles(event);
  if (expired()) return;
  const deliveries = [];
  // Account-specific actions never go to a group.
  if (!account && !row.model && type !== "restored") {
    const history=historyForBatch(bots?.readMain);
    const seen = new Set();
    const configured = destinations();
    const overrides = bots && configured.length ? await bots.overrides() : [];
    for (const channel of configured) {
      const cfg = telegramConfig(channel);
      if (overrides.includes(channel)) continue;
      const chosen = deliveryFor(event,cfg.events,{},channel==="premium");
      if (!chosen || seen.has(cfg.token+":"+cfg.chat) || expired()) continue;
      seen.add(cfg.token + ":" + cfg.chat);
      deliveries.push(bots ? bots.sendLegacyAlert(cfg,channel,chosen,expired,history)
        : presentAlert(chosen,history,expired).then(alert=>alert&&sendTelegram(cfg,alert.text,null,fetch,alert.presentation)));
    }
    if (bots) deliveries.push(bots.broadcast(event, profiles, seen, expired,history));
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
    const payload = JSON.stringify({ title, body, start: row.start, player: row.player, type:chosen.type,
      tag: JSON.stringify([chosen.type,row.fdGame,row.playerKey,row.side,row.tpLine,row.fdLine,event.at]) });
    const deliver = () => sendPush(sub.subscription, payload, {
      vapidDetails: { ...keys, subject: process.env.P2_PUSH_SUBJECT || "https://sport.weienwong.online" },
      TTL: ttl, urgency: "high", timeout: 10000
    });
    const attempt = bots?.history ? bots.history.track({ channel: 'Push', project: PHASE2,
      destination: sub.account, category: chosen.type, subject: row.player }, deliver) : deliver();
    pushes.push(attempt.catch(async error => {
      if ([404, 410].includes(error.statusCode)) await pool.query("DELETE FROM p2_push WHERE endpoint=$1", [sub.endpoint]);
      else throw error;
    }));
  }
  const results = await Promise.all([telegramDone, Promise.allSettled(pushes)]);
  for (const r of results.flat()) if (r.status === "rejected") {
    logger.warn("Phase 2 notification failed", { type, status: r.reason?.statusCode ?? "unavailable" });
  }
}
