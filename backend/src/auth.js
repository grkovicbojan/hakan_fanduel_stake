// HTTP Basic auth with one shared password (any user name). Enough for a
// test tool behind HTTPS; the server refuses to listen on a public address
// without it. Wrong guesses are limited per client address, so a short
// password can't simply be tried over and over.
import crypto from 'node:crypto';

const digest = s => crypto.createHash('sha256').update(s).digest();
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60_000;

export function basicAuth(password, now = () => Date.now()) {
  const expected = digest(password);
  const failures = new Map(); // ip -> { count, firstMs }

  return (req, res, next) => {
    const t = now();
    const ip = req.ip ?? 'unknown';
    let f = failures.get(ip);
    if (f && t - f.firstMs > WINDOW_MS) { failures.delete(ip); f = undefined; }
    if (f && f.count >= MAX_FAILURES) {
      res.set('Retry-After', String(Math.ceil((f.firstMs + WINDOW_MS - t) / 1000)));
      return res.status(429).send('Too many wrong passwords. Try again later.');
    }

    const header = req.headers.authorization ?? '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const given = decoded.slice(decoded.indexOf(':') + 1);
      if (crypto.timingSafeEqual(digest(given), expected)) return next();
      if (failures.size > 10_000) failures.clear();
      failures.set(ip, { count: (f?.count ?? 0) + 1, firstMs: f?.firstMs ?? t });
    }
    res.set('WWW-Authenticate', 'Basic realm="BetBurger API test", charset="UTF-8"').status(401).send('Password required');
  };
}

export function isLoopback(host) {
  return ['127.0.0.1', '::1', 'localhost'].includes(host);
}
