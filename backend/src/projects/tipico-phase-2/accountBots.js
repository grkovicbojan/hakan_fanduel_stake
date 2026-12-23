import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PHASE2 } from '../../../../shared/projects.mjs';
import { all, one } from '../../common/db/portal.js';
import { UserError } from '../../common/http.js';
import { categories, sendTelegram, telegram, destinations } from './notify.js';

// Restoration is private to the browser account. A Telegram chat can be a group.
const options = Object.fromEntries(Object.entries(categories).filter(([key]) => key !== 'restored'));

function validateToken(token) {
  if (!/^[1-9]\d{0,19}:[A-Za-z0-9_-]{20,128}$/.test(token)) throw new UserError('Check the bot token format.');
}

export class AccountBots {
  constructor(db, admin, keyFile, send = fetch) {
    this.db = db;
    this.admin = admin;
    this.keyFile = keyFile;
    this.send = send;
  }

  // Keep the key out of PostgreSQL and the downloadable extension directory.
  key(create) {
    if (this.secret) return this.secret;
    if (create) {
      mkdirSync(dirname(this.keyFile), { recursive: true, mode: 0o700 });
      try { writeFileSync(this.keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const key = readFileSync(this.keyFile);
    if (key.length !== 32) throw Error('Invalid Telegram key file');
    return this.secret = key;
  }

  seal(owner, token) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(true), nonce);
    cipher.setAAD(Buffer.from(owner));
    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  open(row) {
    const data = row.sealed_token;
    const decipher = createDecipheriv('aes-256-gcm', this.key(false), data.subarray(0, 12));
    decipher.setAAD(Buffer.from(row.admin_name == null ? 'user:' + row.user_name : 'admin:' + row.admin_name));
    decipher.setAuthTag(data.subarray(12, 28));
    const token = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString();
    return { token, chat: row.chat_id };
  }

  // Only the route without a name refers to the signed-in administrator.
  async target(name) {
    if (name == null) return { column: 'admin_name', name: this.admin, eligible: true };
    const user = await one(this.db,
      'SELECT name, password_hash IS NOT NULL AND $2=ANY(pages) AS eligible FROM users WHERE name=$1',
      [name, PHASE2]);
    if (!user) throw new UserError('No such user.');
    return { column: 'user_name', ...user };
  }

  async settings(name) {
    const target = await this.target(name);
    const row = await one(this.db, 'SELECT chat_id, enabled, events FROM account_telegram WHERE ' +
      target.column + '=$1', [target.name]);
    return { name: target.name, eligible: target.eligible, hasToken: !!row, chat: row?.chat_id ?? '',
      enabled: row?.enabled ?? false, events: row?.events ?? ['movement'], options };
  }

  // Opt-in setup for a new bot. Do not acknowledge updates, modify a webhook,
  // or expose messages or chat IDs unrelated to the one-time command.
  async findChat(body) {
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    validateToken(token);
    const code = body?.code;
    if (typeof code !== 'string' || !/^[a-f0-9]{16}$/.test(code)) throw new UserError('Request a new setup code.');
    let data;
    try {
      const response = await this.send('https://api.telegram.org/bot' + token + '/getUpdates', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000)
      });
      if (response.ok) data = await response.json();
    } catch { /* Do not propagate a token-bearing URL. */ }
    if (!data?.ok || !Array.isArray(data.result)) {
      throw new UserError('Cannot read bot updates. Check the token or enter the chat ID manually.');
    }
    const chats = new Set();
    for (const { message } of data.result) {
      if (message?.text === '/start ' + code && Number.isSafeInteger(message.chat?.id) &&
          message.date >= Date.now() / 1000 - 600) chats.add(String(message.chat.id));
    }
    if (chats.size !== 1) throw new UserError('No unique match. Send the exact command within 10 minutes or enter the chat ID manually.');
    return { chat: [...chats][0] };
  }

  async save(name, body) {
    const target = await this.target(name);
    const { enabled, events } = body ?? {};
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    const chat = typeof body?.chat === 'string' ? body.chat.trim() : '';
    if (!/^(?:-?[1-9]\d{0,18}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(chat))
      throw new UserError('Enter a numeric chat ID or a public channel @username.');
    if (typeof enabled !== 'boolean' || !Array.isArray(events) || events.length > Object.keys(options).length ||
        !events.every(k => typeof k === 'string' && Object.hasOwn(options, k)) || (enabled && !events.length))
      throw new UserError('Choose at least one supported event for automatic alerts.');
    const args = [target.name, chat, enabled, [...new Set(events)]];
    if (token) {
      validateToken(token);
      const owner = name == null ? 'admin:' + this.admin : 'user:' + name;
      await this.db.query(`INSERT INTO account_telegram (${target.column},chat_id,enabled,events,sealed_token)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (${target.column}) DO UPDATE SET
        chat_id=$2,enabled=$3,events=$4,sealed_token=$5`, [...args, this.seal(owner, token)]);
    } else {
      const result = await this.db.query(`UPDATE account_telegram SET chat_id=$2,enabled=$3,events=$4
        WHERE ${target.column}=$1`, args);
      if (!result.rowCount) throw new UserError('Enter a bot token first.');
    }
    return this.settings(name);
  }

  async remove(name) {
    const target = await this.target(name);
    await this.db.query('DELETE FROM account_telegram WHERE ' + target.column + '=$1', [target.name]);
    return this.settings(name);
  }

  async deliver(name, text, file) {
    const target = await this.target(name);
    if (!target.eligible) throw new UserError('This account needs a password and Phase 2 access.');
    const row = await one(this.db, 'SELECT * FROM account_telegram WHERE ' + target.column + '=$1', [target.name]);
    if (!row) throw new UserError('Save the bot token and chat ID first.');
    let cfg;
    try { cfg = this.open(row); }
    catch { throw new UserError('Cannot read the saved bot token. Check the server key or enter the token again.'); }
    try { await sendTelegram(cfg, text, file, this.send); }
    catch (e) { throw new UserError(e.message); }
  }

  async channels() {
    const result = destinations();
    if (await one(this.db, 'SELECT 1 FROM account_telegram WHERE admin_name=$1', [this.admin])) result.push('my bot');
    return result;
  }

  share(channel, text, file) {
    return channel === 'my bot' ? this.deliver(null, text, file) : telegram(channel, text, file, this.send);
  }

  async broadcast(type, text, seen, expired) {
    if (!Object.hasOwn(options, type)) return;
    const rows = await all(this.db, `SELECT t.* FROM account_telegram t LEFT JOIN users u ON u.name=t.user_name
      WHERE t.enabled AND $1=ANY(t.events) AND
        (t.admin_name=$2 OR (u.password_hash IS NOT NULL AND $3=ANY(u.pages)))`, [type, this.admin, PHASE2]);
    await Promise.all(rows.map(async row => {
      if (expired()) return;
      const cfg = this.open(row);
      const key = cfg.token + ':' + cfg.chat;
      if (seen.has(key)) return;
      seen.add(key);
      await sendTelegram(cfg, text, null, this.send);
    }));
  }
}
