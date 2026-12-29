// Site users and the pages each may open.
// The admin (ADMIN_USER / ADMIN_PASSWORD in .env) sees every page and manages users here.
// Users live in the database with a scrypt password hash; a user without a password cannot log in yet.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { projects, PHASE2, RESEARCH } from '../../../shared/projects.mjs';
import { all, one, tx } from './db/portal.js';

const scrypt = promisify(crypto.scrypt);

export const PAGES = projects;
export const ALL_PAGES = PAGES.map(p => p.id);

const NAME = /^[a-z0-9._-]{2,32}$/;
const MIN_PASSWORD = 8;

export class UserInputError extends Error {}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(got, expected);
}

const view = r => ({ channels: { telegram: r.allow_telegram, whatsapp: r.allow_whatsapp, push: r.allow_push }, name: r.name, pages: r.pages, hasPassword: Boolean(r.password_hash), createdMs: Number(r.created_ms), updatedMs: Number(r.updated_ms) });

export class Users extends EventEmitter {
  constructor(db, clearPrivateState) {
    super();
    this.setMaxListeners(0);
    this.db = db;
    this.clearPrivateState = clearPrivateState;
  }

  async list() {
    return (await all(this.db, 'SELECT * FROM users ORDER BY name')).map(view);
  }

  async pushRecipients(accounts) {
    const rows = await all(this.db,
      'SELECT name FROM users WHERE name=ANY($1::text[]) AND $2=ANY(pages) AND password_hash IS NOT NULL AND allow_push',
      [accounts, PHASE2]);
    return rows.map(row => row.name);
  }

  async setChannels(name, access) {
    const { telegram, whatsapp, push } = access ?? {};
    if (![telegram, whatsapp, push].every(value => typeof value === 'boolean')) {
      throw new UserInputError('Choose permissions for all three channels.');
    }
    const user = await one(this.db, `UPDATE users SET allow_telegram=$2,allow_whatsapp=$3,allow_push=$4,updated_ms=$5
      WHERE name=$1 RETURNING *`, [name, telegram, whatsapp, push, Date.now()]);
    if (!user) throw new UserInputError('No such user.');
    return view(user);
  }

  /** Creates or updates a user. `password` is optional on update; pages replace the old list. */
  async save(rawName, { pages, password } = {}) {
    const name = String(rawName || '').trim().toLowerCase();
    if (!NAME.test(name)) throw new UserInputError('User name: 2–32 letters, digits, dot, dash or underscore');
    if (!Array.isArray(pages) || pages.some(p => !ALL_PAGES.includes(p) && !(p===RESEARCH && pages.includes(PHASE2)))) throw new UserInputError(`Projects must be some of: ${ALL_PAGES.join(', ')}`);
    if (password != null && password !== '' && String(password).length < MIN_PASSWORD) {
      throw new UserInputError(`Password: at least ${MIN_PASSWORD} characters`);
    }
    const hash = password ? await hashPassword(String(password)) : null;
    const now = Date.now();
    const ended = await tx(this.db, async client => {
      await client.query(
        `INSERT INTO users (name, password_hash, pages, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (name) DO UPDATE SET pages = EXCLUDED.pages, updated_ms = EXCLUDED.updated_ms,
           password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash)`,
        [name, hash, [...new Set(pages)], now],
      );
      return hash ? this.endSessions(name, client) : [];
    });
    this.notifyEnded(ended);
    this.emit('access', name, pages);
    return view(await one(this.db, 'SELECT * FROM users WHERE name = $1', [name]));
  }

  async endSessions(name, db = this.db) {
    return all(db, 'DELETE FROM portal_sessions WHERE account=$1 AND NOT is_admin RETURNING id', [name.toLowerCase()]);
  }

  notifyEnded(rows) {
    for (const row of rows) this.emit('session-ended', row.id);
  }

  async remove(rawName) {
    const name = String(rawName || '').toLowerCase();
    const { rowCount, ended } = await tx(this.db, async client => {
      const { rowCount } = await client.query('DELETE FROM users WHERE name=$1', [name]);
      if (rowCount) await this.clearPrivateState?.(name);
      return { rowCount, ended: await this.endSessions(name, client) };
    });
    this.notifyEnded(ended);
    this.emit('access', name, []);
    return rowCount > 0;
  }

  async verify(rawName, password) {
    const name = String(rawName || '').trim().toLowerCase();
    const row = await one(this.db, 'SELECT name,password_hash,pages FROM users WHERE name=$1', [name]);
    if (!row?.password_hash || !(await checkPassword(String(password), row.password_hash))) return null;
    const user = { name: row.name, isAdmin: false, pages: row.pages };
    // Internal concurrency check only, never serialized into an API response.
    Object.defineProperty(user, 'passwordHash', { value: row.password_hash });
    return user;
  }
}
