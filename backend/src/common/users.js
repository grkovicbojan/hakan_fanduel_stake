// Site users and the pages each may open.
// The admin (ADMIN_USER / ADMIN_PASSWORD in .env) sees every page and manages users here.
// Users live in the database with a scrypt password hash; a user without a password cannot log in yet.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { projects, PHASE2 } from '../../../shared/projects.mjs';
import { all, one } from './db/portal.js';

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

const view = r => ({ name: r.name, pages: r.pages, hasPassword: Boolean(r.password_hash), createdMs: Number(r.created_ms), updatedMs: Number(r.updated_ms) });

export class Users extends EventEmitter {
  constructor(db) {
    super();
    this.setMaxListeners(0);
    this.db = db;
    // Basic auth sends the password with every request; scrypt on each one would be slow.
    this.recent = new Map(); // Cache password verification, never project grants.
  }

  async list() {
    return (await all(this.db, 'SELECT * FROM users ORDER BY name')).map(view);
  }

  async pushRecipients(accounts) {
    const rows = await all(this.db,
      'SELECT name FROM users WHERE name=ANY($1::text[]) AND $2=ANY(pages) AND password_hash IS NOT NULL',
      [accounts, PHASE2]);
    return rows.map(row => row.name);
  }

  /** Creates or updates a user. `password` is optional on update; pages replace the old list. */
  async save(rawName, { pages, password } = {}) {
    const name = String(rawName || '').trim().toLowerCase();
    if (!NAME.test(name)) throw new UserInputError('User name: 2–32 letters, digits, dot, dash or underscore');
    if (!Array.isArray(pages) || pages.some(p => !ALL_PAGES.includes(p))) throw new UserInputError(`Projects must be some of: ${ALL_PAGES.join(', ')}`);
    if (password != null && password !== '' && String(password).length < MIN_PASSWORD) {
      throw new UserInputError(`Password: at least ${MIN_PASSWORD} characters`);
    }
    const hash = password ? await hashPassword(String(password)) : null;
    const now = Date.now();
    await this.db.query(
      `INSERT INTO users (name, password_hash, pages, created_ms, updated_ms) VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (name) DO UPDATE SET pages = EXCLUDED.pages, updated_ms = EXCLUDED.updated_ms,
         password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash)`,
      [name, hash, [...new Set(pages)], now],
    );
    this.recent.clear();
    this.emit('access', name, pages);
    return view(await one(this.db, 'SELECT * FROM users WHERE name = $1', [name]));
  }

  async remove(rawName) {
    const { rowCount } = await this.db.query('DELETE FROM users WHERE name = $1', [String(rawName || '').toLowerCase()]);
    this.recent.clear();
    this.emit('access', String(rawName || '').toLowerCase(), []);
    return rowCount > 0;
  }

  /** The user for these credentials, or null. */
  async verify(rawName, password) {
    const name = String(rawName || '').trim().toLowerCase();
    const key = crypto.createHash('sha256').update(`${name}:${password}`).digest('hex');
    const hit = this.recent.get(key);
    const row = await one(this.db, 'SELECT name,password_hash,pages FROM users WHERE name = $1', [name]);
    if (!row?.password_hash) return null;
    if (!hit || hit.until <= Date.now() || hit.hash !== row.password_hash) {
      if (!(await checkPassword(String(password), row.password_hash))) return null;
      if (this.recent.size > 1000) this.recent.clear();
      this.recent.set(key, { hash: row.password_hash, until: Date.now() + 60_000 });
    }
    return { name: row.name, isAdmin: false, pages: row.pages };
  }
}
