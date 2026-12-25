import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PHASE2 } from '../../../../shared/projects.mjs';
import { all, one } from '../../common/db/portal.js';
import { UserError } from '../../common/http.js';
import { deliveryFor, rulesFrom } from './personal.js';
import { valueAlertFor, valueMessage } from './valueAlerts.js';
import { defaults } from '../../../../shared/marketRules.mjs';
import { categories, message } from './notify.js';
import { sendTelegram, telegram, destinations } from '../../common/telegram.js';
import { groupRoute, NotificationHistory, WhatsAppDrafts } from '../../common/notifications.js';
import { groupEvents, projectEvents, telegramProjectEvents, isGroup } from '../../../../shared/notificationRules.mjs';

// Restoration is private to the browser account. A Telegram chat can be a group.
const options = Object.fromEntries(Object.entries(categories).filter(([key]) => key !== 'restored'));

const premiumOptions = Object.fromEntries(Object.entries(options).filter(([key]) =>
  ['new','identical','line','odds','alt'].includes(key)));
const premiumSlot = '~premium';

function validateToken(token) {
  if (!/^[1-9]\d{0,19}:[A-Za-z0-9_-]{20,128}$/.test(token)) throw new UserError('Check the bot token format.');
}

export class AccountBots {
  constructor(db, admin, keyFile, send = fetch) {
    this.db = db;
    this.admin = admin;
    this.premiumOwner = '~premium:' + admin;
    this.keyFile = keyFile;
    this.send = send;
    this.history = new NotificationHistory(db);
    this.whatsapp = new WhatsAppDrafts(db, admin);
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
    if (isGroup(name)) return { column: 'admin_name', name: name + ':' + this.admin, eligible: true };
    if (name === premiumSlot) return {column:'admin_name',name:this.premiumOwner,eligible:true};
    if (name == null) return { column: 'admin_name', name: this.admin, eligible: true };
    const user = await one(this.db,
      'SELECT name, allow_telegram AS allowed, password_hash IS NOT NULL AND $2=ANY(pages) AS eligible FROM users WHERE name=$1',
      [name, PHASE2]);
    if (!user) throw new UserError('No such user.');
    return { column: 'user_name', ...user };
  }

  async settings(name) {
    const target = await this.target(name);
    const row = await one(this.db, 'SELECT chat_id, enabled, events, minimum, margin, routing FROM account_telegram WHERE ' +
      target.column + '=$1', [target.name]);
    const premium = name===premiumSlot;
    const group = isGroup(name);
    const route = row?.routing;
    const label = route?.label ?? (name === '~internal' ? 'Internal' : 'New group');
    return { group, label, projects: route?.projects ?? [PHASE2], photo: route?.photo ?? false, video: route?.video ?? false,
      bot: route?.bot, groupType: route?.groupType, allowed: target.allowed !== false,
      name: group ? label : premium ? 'Premium' : target.name, premium, minimum:row?.minimum ?? defaults.minimum, margin:row?.margin ?? defaults.margin, eligible: target.eligible, hasToken: !!row, chat: row?.chat_id ?? '',
      enabled: row?.enabled ?? false, events: row?.events ?? (premium ? ['identical'] : ['movement']), options:group ? groupEvents : premium ? premiumOptions : options };
  }

  async inventory() {
    const groups = await all(this.db, `SELECT routing, chat_id, enabled, events, minimum, margin
      FROM account_telegram WHERE routing->>'owner'=$1 ORDER BY routing->>'label'`,[this.admin]);
    const accounts = await all(this.db, `SELECT u.name,u.allow_telegram AS allowed,
      u.password_hash IS NOT NULL AND $1=ANY(u.pages) AS eligible,
      t.user_name IS NOT NULL AS configured,t.enabled FROM users u LEFT JOIN account_telegram t ON u.name=t.user_name
      ORDER BY u.name`,[PHASE2]);
    return { accounts, groups: groups.map(r=>({ ...r.routing, chat:r.chat_id, enabled:r.enabled, events:r.events,
      minimum:r.minimum, margin:r.margin })), personal:await this.settings(), premium:await this.settings(premiumSlot),
      legacy:destinations() };
  }

  // Read-only checks. A bot username is not a destination chat ID.
  async inspect(token, chat) {
    const read = async (method, params) => {
      try {
        const res = await this.send('https://api.telegram.org/bot' + token + '/' + method, {
          method:'POST', body:new URLSearchParams(params), signal:AbortSignal.timeout(10000), redirect:'error'
        });
        const data = await res.json();
        if (res.ok && data.ok) return data.result;
      } catch { /* Never propagate a URL containing the token. */ }
      throw new UserError('Could not verify the bot and chat. Check the token, chat ID and group membership.');
    };
    const bot = await read('getMe');
    const group = await read('getChat',{chat_id:chat});
    if (!bot?.is_bot || !bot.username || !['group','supergroup','channel'].includes(group?.type) ||
      !Number.isSafeInteger(group.id) || group.id >= 0 || (!chat.startsWith('@') && String(group.id)!==chat)) {
      throw new UserError('Choose a Telegram group, supergroup or channel, not a private account.');
    }
    const member = await read('getChatMember', {chat_id:String(group.id), user_id:String(bot.id)});
    if (!['administrator','member','creator'].includes(member?.status) ||
        (group.type==='channel' && !member.can_post_messages)) {
      throw new UserError('Add this bot to the group or grant it permission to post.');
    }
    return { bot: '@'+bot.username, groupType:group.type, chat:String(group.id), title:group.title };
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
    let addressed;
    for (const { message } of data.result) {
      if (!Number.isSafeInteger(message?.chat?.id) || !(message.date >= Date.now()/1000-600)) continue;
      const command = message.text;
      if (command === '/start ' + code) chats.add(String(message.chat.id));
      if (!command?.startsWith('/start@') || !command.endsWith(' '+code)) continue;
      if (!addressed) {
        try {
          const res = await this.send('https://api.telegram.org/bot'+token+'/getMe', {
            method:'POST', redirect:'error', signal:AbortSignal.timeout(10000)
          });
          const bot = await res.json();
          if (res.ok && bot.ok && bot.result?.username) addressed = '/start@'+bot.result.username.toLowerCase()+' '+code;
        } catch { /* A manual chat ID is still possible. */ }
        if (!addressed) throw new UserError('Cannot verify the addressed bot. Enter the chat ID manually.');
      }
      if (command.toLowerCase() === addressed) chats.add(String(message.chat.id));
    }
    if (chats.size !== 1) throw new UserError('No unique match. Send the exact command within 10 minutes or enter the chat ID manually.');
    return { chat: [...chats][0] };
  }

  async save(name, body) {
    const target = await this.target(name);
    const { enabled, events } = body ?? {};
    const group = isGroup(name);
    const permitted = group ? groupEvents : name===premiumSlot ? premiumOptions : options;
    const { minimum, margin } = group || name===premiumSlot ? rulesFrom(body) : defaults;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    const chat = typeof body?.chat === 'string' ? body.chat.trim() : '';
    if (!/^(?:-?[1-9]\d{0,18}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(chat))
      throw new UserError('Enter a numeric chat ID or a public channel @username.');
    if (typeof enabled !== 'boolean' || !Array.isArray(events) || events.length > Object.keys(permitted).length ||
        !events.every(k => typeof k === 'string' && Object.hasOwn(permitted, k)) || (enabled && !events.length))
      throw new UserError('Choose at least one supported event for automatic alerts.');
    let routing = null;
    let destination = chat;
    if (group) {
      const route = groupRoute(body, telegramProjectEvents);
      if (events.includes('value') && events.some(key => Object.hasOwn(projectEvents[PHASE2],key))) {
        throw new UserError('Value bets only cannot be combined with other Phase 2 events.');
      }
      if (!route.projects.includes(PHASE2)) route.photo = route.video = false;
      const saved = await one(this.db,'SELECT * FROM account_telegram WHERE admin_name=$1',[target.name]);
      if (enabled && route.projects.some(id => !events.some(key => Object.hasOwn(telegramProjectEvents[id],key)))) {
        throw new UserError('Select an event for each enabled project.');
      }
      if (token || saved?.chat_id !== chat || (enabled && !saved?.enabled)) {
        if (!token && !saved) throw new UserError('Enter a bot token first.');
        if (token) validateToken(token);
        const verified = await this.inspect(token || this.open(saved).token,chat);
        destination = verified.chat;
        routing = { bot:verified.bot, groupType:verified.groupType };
      } else routing = saved.routing;
      routing = { ...routing, ...route, slot:name, owner:this.admin };
    }
    const args = [target.name, destination, enabled, [...new Set(events)],minimum,margin,routing];
    if (token) {
      validateToken(token);
      const owner = target.column==='admin_name' ? 'admin:' + target.name : 'user:' + name;
      await this.db.query(`INSERT INTO account_telegram (${target.column},chat_id,enabled,events,minimum,margin,routing,sealed_token)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (${target.column}) DO UPDATE SET
        chat_id=$2,enabled=$3,events=$4,minimum=$5,margin=$6,routing=$7,sealed_token=$8,revision=gen_random_uuid()`, [...args, this.seal(owner, token)]);
    } else {
      const result = await this.db.query(`UPDATE account_telegram SET chat_id=$2,enabled=$3,events=$4,minimum=$5,margin=$6,routing=$7,revision=gen_random_uuid()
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

  async sendRow(row, text, { file, category='test', subject, project, expires, retryOf, config, snapshot } = {}) {
    const destination = row.routing?.label ?? row.user_name ?? (row.admin_name===this.premiumOwner ? 'Premium' : 'My Telegram');
    // A short-lived price may have been corrected even before a retry.
    const retryable = !file && !['share','favorite','watch','value'].includes(category);
    const meta = { destination, category, subject, project, revision:row.revision, retryOf, snapshot,
      text:retryable ? text : null, expires };
    try {
      await this.history.track(meta, () => sendTelegram(config ?? this.open(row),text,file,this.send));
    } catch (error) {
      throw new UserError(error.message.startsWith('Telegram delivery failed.') ? error.message
        : 'Could not deliver the message. Check the saved token and server key.');
    }
  }

  async deliver(name, text, file, meta = {}) {
    const target = await this.target(name);
    if (!target.eligible || target.allowed === false) throw new UserError('This account needs a password, Phase 2 and Telegram access.');
    const row = await one(this.db, 'SELECT * FROM account_telegram WHERE ' + target.column + '=$1', [target.name]);
    if (!row) throw new UserError('Save the bot token and chat ID first.');
    if (row.routing && meta.project && !row.routing.projects.includes(meta.project)) throw new UserError('Project access is disabled.');
    if (row.routing && file && !row.routing[file.mime.startsWith('video/') ? 'video' : 'photo']) {
      throw new UserError('Sharing this type of file is not allowed for this group.');
    }
    await this.sendRow(row,text,{file,...meta});
  }

  async retry(id) {
    const entry = await this.history.claim(id);
    const row = await one(this.db,`SELECT t.* FROM account_telegram t LEFT JOIN users u ON t.user_name=u.name
      WHERE t.revision=$1 AND (t.admin_name=ANY($2::text[]) OR t.routing->>'owner'=$3
        OR (u.allow_telegram AND u.password_hash IS NOT NULL AND $4=ANY(u.pages)))`,
      [entry.revision, [this.admin,this.premiumOwner],this.admin,PHASE2]);
    if (!row || (entry.category!=='test' && (!row.enabled || !row.events.includes(entry.category)))) {
      throw new UserError('Permissions or destination changed. Review the current settings.');
    }
    const expires = entry.retry_until.getTime();
    if (expires <= Date.now()) throw new UserError('This message has expired.');
    await this.sendRow(row,entry.retry_text,{ category:entry.category, project:entry.project, subject:entry.subject, retryOf:entry.id, expires });
  }

  // The account can choose delivery categories, never its own credentials or destination.
  async subscriptions(name, changes) {
    const target = await this.target(name);
    if (!target.allowed && target.column === 'user_name') {
      if (changes) throw new UserError('Telegram is disabled for this account.');
      return { configured:false, allowed:false, events:[], enabled:false, options };
    }
    if (changes) {
      const { enabled, events } = changes;
      if (typeof enabled!=="boolean" || !Array.isArray(events) || events.length>Object.keys(options).length ||
        (enabled && !events.length) || !events.every(k=>typeof k==="string" && Object.hasOwn(options,k))) {
        throw new UserError("Choose at least one supported alert.");
      }
      const saved = await this.db.query(`UPDATE account_telegram SET enabled=$2,events=$3,revision=gen_random_uuid() WHERE ${target.column}=$1`,
        [target.name,enabled,[...new Set(events)]]);
      if (!saved.rowCount) throw new UserError("Ask an administrator to set up your Telegram destination.");
    }
    const { hasToken, enabled, events } = await this.settings(name);
    return { configured:hasToken, enabled, events, options };
  }

  // Telegram group membership and portal grants are separate. A group
  // change is possible only from an explicit, confirmed administrator action.
  async groupMember({action,userId,chat,confirmed}={}, name=premiumSlot) {
    if (name !== premiumSlot && !isGroup(name)) throw new UserError('Choose a group destination.');
    const methods = {check:"getChatMember",approve:"approveChatJoinRequest",decline:"declineChatJoinRequest",remove:"unbanChatMember"};
    if (!Object.hasOwn(methods,action) || typeof userId!=="string" || !/^[1-9]\d{0,15}$/.test(userId) ||
        !Number.isSafeInteger(Number(userId))) throw new UserError("Enter a numeric Telegram user ID.");
    if (action!=="check" && confirmed!==true) throw new UserError("Confirm the group action first.");
    const stored=await one(this.db,"SELECT * FROM account_telegram WHERE admin_name=$1",[(await this.target(name)).name]);
    if (!stored || stored.chat_id!==chat || !/^(-\d+|@)/.test(chat)) throw new UserError("Save a Premium or group destination first.");
    const basic = stored.routing ? stored.routing.groupType==='group' : !/^(-100\d+|@)/.test(chat);
    if (basic && action!=='check') throw new UserError('Only membership checks are supported for basic groups.');
    const cfg=this.open(stored);
    const invoke=async method=>{
      try {
        const res=await this.send("https://api.telegram.org/bot"+cfg.token+"/"+method,{
          method:"POST",body:new URLSearchParams({chat_id:cfg.chat,user_id:userId}),
          signal:AbortSignal.timeout(10000),redirect:"error"
        });
        const result=await res.json();
        if (res.ok && result.ok) return result.result;
      } catch { /* The transport URL includes the token. */ }
      throw new UserError("Telegram did not confirm this action. Check membership, pending requests and bot permissions before retrying.");
    };
    if (action==="check" || action==="remove") {
      const member=await invoke(methods.check);
      if (String(member?.user?.id)!==userId) throw new UserError("Cannot verify the Telegram account.");
      if (action==="check") return {status:member.status};
      if (member.user.is_bot || !["member","restricted"].includes(member.status)) {
        throw new UserError("Only a current, non-administrator member can be removed.");
      }
    }
    if (await invoke(methods[action])!==true) throw new UserError("Group change not confirmed.");
    return {status:({approve:"approved",decline:"declined",remove:"removed"})[action]};
  }

  async members() {
    return (await all(this.db,'SELECT user_name FROM premium_access')).map(r=>r.user_name);
  }

  async grant(name, enabled) {
    if (typeof enabled !== 'boolean') throw new UserError('Choose an access setting.');
    if (enabled) {
      const user = await this.target(name);
      if (!user.eligible || user.column!=='user_name') throw new UserError('Grant Phase 2 access and set a password first.');
      await this.db.query('INSERT INTO premium_access VALUES ($1) ON CONFLICT DO NOTHING',[name]);
    } else await this.db.query('DELETE FROM premium_access WHERE user_name=$1',[name]);
    return this.members();
  }

  async premiumRules(name,admin) {
    if (!admin && !await one(this.db,'SELECT 1 FROM premium_access WHERE user_name=$1',[name])) return null;
    return await one(this.db,'SELECT minimum,margin FROM account_telegram WHERE admin_name=$1',[this.premiumOwner])
      ?? (destinations().includes('premium') ? defaults : null);
  }

  async overrides() {
    const rows = await all(this.db,'SELECT admin_name FROM account_telegram WHERE admin_name=ANY($1::text[])',
      [[this.premiumOwner, '~internal:'+this.admin]]);
    return rows.map(r=>r.admin_name===this.premiumOwner ? 'premium' : 'internal');
  }

  async shareRules(channel, fallback) {
    if (channel==='premium') return this.premiumRules(this.admin,true);
    if (!isGroup(channel)) return fallback;
    const target = await this.target(channel);
    const row = await one(this.db,`SELECT minimum,margin FROM account_telegram
      WHERE admin_name=$1 AND routing->'projects' ? $2`,[target.name,PHASE2]);
    if (!row) throw new UserError('This group is not configured for Phase 2.');
    return row;
  }

  async channelInfo() {
    const info = Object.fromEntries(destinations().map(key=>[key,{label:key,photo:true,video:true}]));
    const rows = await all(this.db,`SELECT admin_name,routing FROM account_telegram
      WHERE admin_name=ANY($1::text[]) OR routing->>'owner'=$2`,[[this.admin,this.premiumOwner],this.admin]);
    for (const {admin_name,routing} of rows) {
      if (routing) {
        if (routing.slot==='~internal') delete info.internal;
        if (routing.projects.includes(PHASE2)) {
          info[routing.slot] = {label:routing.label,photo:routing.photo,video:routing.video};
        }
      } else {
        const label = admin_name===this.admin ? 'my bot' : 'premium';
        info[label] = {label,photo:true,video:true};
      }
    }
    return info;
  }

  async channels() { return Object.keys(await this.channelInfo()); }

  async sendLegacy(channel, text, file, category, subject) {
    return this.history.track({ project:PHASE2, destination:channel, category, subject },
      () => telegram(channel, text, file, this.send));
  }

  async share(channel, text, file, subject) {
    const category = file ? (file.mime.startsWith('video/') ? 'video' : 'photo') : 'share';
    const meta = { category, project:PHASE2, subject };
    if (channel==='my bot') return this.deliver(null,text,file,meta);
    if (isGroup(channel)) return this.deliver(channel,text,file,meta);
    if (channel==='premium' && (await this.settings(premiumSlot)).hasToken) return this.deliver(premiumSlot,text,file,meta);
    if (!destinations().includes(channel) || (await this.overrides()).includes(channel)) throw new UserError('Choose a configured Telegram destination.');
    return this.sendLegacy(channel,text,file,category,subject);
  }

  // A dedicated stream avoids exposing forecasts to push, personal, legacy
  // or Premium subscriptions. Do not wait for a posted ALT or an odds event.
  async broadcastValues(changes, expired) {
    const groups = await all(this.db, `SELECT * FROM account_telegram WHERE enabled AND 'value'=ANY(events)
      AND routing->>'owner'=$1 AND routing->'projects' ? $2`, [this.admin,PHASE2]);
    const seen = new Set();
    const attempts = await Promise.allSettled(groups.map(async group => {
      const config = this.open(group);
      const deliveries = [];
      for (const change of changes) {
        const alert = valueAlertFor(change,group);
        if (!alert || expired(alert.row)) continue;
        const key = JSON.stringify([config.token,config.chat,alert.row.bet]);
        if (seen.has(key)) continue;
        seen.add(key);
        const {text,subject,snapshot} = valueMessage(alert);
        deliveries.push(this.sendRow(group,text,{config,project:PHASE2,category:'value',subject,snapshot}));
      }
      await Promise.all(deliveries);
    }));
    const failed = attempts.find(r=>r.status==='rejected');
    if (failed) throw failed.reason;
  }

  async broadcast(event, profiles, seen, expired) {
    const rows = await all(this.db, `SELECT t.* FROM account_telegram t LEFT JOIN users u ON u.name=t.user_name
      WHERE t.enabled AND NOT ('value'=ANY(t.events)) AND (t.admin_name=ANY($1::text[]) OR (u.allow_telegram AND u.password_hash IS NOT NULL AND $2=ANY(u.pages))
        OR (t.routing->>'owner'=$3 AND t.routing->'projects' ? $2))`,
      [[this.admin,this.premiumOwner], PHASE2, this.admin]);
    const results = await Promise.allSettled(rows.map(async row => {
      if (expired()) return;
      const premium = row.admin_name===this.premiumOwner;
      const profile = premium || row.routing ? {rules:row} : profiles.get(row.user_name ?? row.admin_name);
      const chosen = deliveryFor(event,row.events,profile,premium);
      if (!chosen) return;
      const config = this.open(row);
      const key = config.token + ':' + config.chat;
      if (seen.has(key)) return;
      seen.add(key);
      const start = +new Date(chosen.row.start);
      const expires = Math.min(start || Infinity, chosen.row.expires ?? Infinity, Date.now()+60000);
      await this.sendRow(row, message(chosen).text, { config, project:PHASE2, category:chosen.type, subject:chosen.row.player, expires });
    }));
    const failed = results.find(r=>r.status==='rejected');
    if (failed) throw failed.reason;
  }
}
