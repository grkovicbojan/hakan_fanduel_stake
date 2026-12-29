import { all, one } from './db/portal.js';
import { UserError } from './http.js';
import { projectById, TRACKER } from '../../../shared/projects.mjs';
import { availableEvents } from '../../../shared/notificationRules.mjs';
import { validPercent } from '../../../shared/marketRules.mjs';

export function groupRoute(input, catalog) {
  const { projects, photo = false, video = false, events, minimum, margin } = input ?? {};
  const label = typeof input?.label === 'string' ? input.label.trim() : '';
  if (!label || label.length > 80 || /[\r\n]/.test(label)) throw new UserError('Enter a label of up to 80 characters.');
  if (!Array.isArray(projects) || !projects.length || !projects.every(k => typeof k === 'string' && Object.hasOwn(projectById,k) && k!==TRACKER)) {
    throw new UserError('Select at least one project.');
  }
  const permitted = availableEvents(projects, catalog);
  if (!Array.isArray(events) || !events.every(k => typeof k === 'string' && Object.hasOwn(permitted,k))) {
    throw new UserError('Choose events from the selected projects.');
  }
  if (![photo, video].every(v => typeof v === 'boolean') || ![minimum,margin].every(validPercent)) {
    throw new UserError('Check media permissions, minimum and margin.');
  }
  return { label, projects: [...new Set(projects)], photo, video };
}

// Drafts deliberately have no credentials, outbound transport or activation flag.
export class WhatsAppDrafts {
  constructor(db, owner) { this.db = db; this.owner = owner; }
  async list() {
    return all(this.db, 'SELECT id, settings, updated_at FROM whatsapp_drafts WHERE owner=$1 ORDER BY updated_at DESC',[this.owner]);
  }
  async update(id, body) {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new UserError('Invalid destination ID.');
    if (body === undefined) {
      await this.db.query('DELETE FROM whatsapp_drafts WHERE id=$1 AND owner=$2',[id,this.owner]);
    } else {
      const route = groupRoute(body);
      const { kind, recipient, events, minimum, margin } = body;
      if (body.enabled !== false || !['phone','group'].includes(kind) || typeof recipient !== 'string' ||
        !(kind === 'phone' ? /^\+[1-9]\d{6,14}$/ : /^[\w.@-]{2,100}$/).test(recipient)) {
        throw new UserError('Only drafts are supported. Enter a phone number with country code or a group ID.');
      }
      await this.db.query(`INSERT INTO whatsapp_drafts(id,owner,settings) VALUES($1,$2,$3)
        ON CONFLICT(id) DO UPDATE SET settings=$3,updated_at=now() WHERE whatsapp_drafts.owner=$2`,
        [id,this.owner,{...route,kind,recipient,events,minimum,margin}]);
    }
    return this.list();
  }
}

export class NotificationHistory {
  constructor(db) { this.db = db; }

  // Provider acceptance is not confirmation that a reader opened the message.
  // Never record a transport exception, subscription, token or original evidence.
  async track(meta, deliver) {
    const { project, channel = 'Telegram', destination, category, subject, revision, retryOf } = meta;
    let failure;
    try { await deliver(); }
    catch (error) { failure = error; throw error; }
    finally {
      const status = failure ? 'Failed' : 'Accepted';
      const reason = failure ? (Number.isInteger(failure.statusCode)
        ? 'Provider returned HTTP ' + failure.statusCode : 'Delivery not confirmed') : null;
      const until = Math.min(Date.now()+300000, meta.expires ?? Infinity);
      const retry = failure && revision && meta.text && until > Date.now();
      try {
        await this.db.query(`INSERT INTO notification_history
          (project,channel,destination,category,subject,status,reason,revision,retry_text,retry_until,retry_of,value_snapshot,value_key,value_amount)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [project,channel,destination,category,subject?.slice(0,160),status,reason,revision,
            retry ? meta.text.slice(0,4000) : null, retry ? new Date(until) : null, retryOf, category==='value' ? meta.snapshot : null,meta.valueKey,meta.valueAmount]);
      } catch { console.error('Could not record notification outcome.'); }
    }
  }

  async list({ before, channel, project, status } = {}) {
    if ([before,channel,project,status].some(v=>v!=null && typeof v!=='string')) throw new UserError('Invalid history filter.');
    if (before != null && !/^[1-9]\d{0,15}$/.test(String(before))) throw new UserError('Invalid history cursor.');
    return all(this.db,`SELECT h.id,h.at,h.project,h.channel,h.destination,h.category,h.subject,h.status,h.reason,
      h.retry_of AS "retryOf", h.claimed, h.value_snapshot AS "valueSnapshot",
      (NOT h.claimed AND h.retry_text IS NOT NULL AND h.retry_until>now()
        AND EXISTS(SELECT 1 FROM account_telegram t WHERE t.revision=h.revision)) AS retryable
      FROM notification_history h WHERE ($1::bigint IS NULL OR id<$1)
        AND ($2::text IS NULL OR channel=$2) AND ($3::text IS NULL OR project=$3) AND ($4::text IS NULL OR status=$4)
      ORDER BY id DESC LIMIT 100`,[before,channel,project,status]);
  }

  async claim(id) {
    if (!/^[1-9]\d{0,15}$/.test(id)) throw new UserError('Invalid history ID.');
    const row = await one(this.db,`UPDATE notification_history SET claimed=true WHERE id=$1 AND NOT claimed
      AND status='Failed' AND retry_until>now() AND retry_text IS NOT NULL RETURNING *`,[id]);
    if (!row) throw new UserError('This message has expired or was already retried.');
    return row;
  }

  async clean() {
    await this.db.query('UPDATE notification_history SET retry_text=NULL WHERE retry_text IS NOT NULL AND (claimed OR retry_until<=now())');
    await this.db.query("DELETE FROM notification_history WHERE at<now()-interval '30 days'");
  }
}
