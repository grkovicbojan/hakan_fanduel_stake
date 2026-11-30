// HTTP Basic auth with one shared password (any user name). Enough for a
// test tool behind HTTPS; the server refuses to listen on a public address
// without it.
import crypto from 'node:crypto';

const digest = s => crypto.createHash('sha256').update(s).digest();

export function basicAuth(password) {
  const expected = digest(password);
  return (req, res, next) => {
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const given = decoded.slice(decoded.indexOf(':') + 1);
      if (crypto.timingSafeEqual(digest(given), expected)) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="BetBurger API test", charset="UTF-8"').status(401).send('Password required');
  };
}

export function isLoopback(host) {
  return ['127.0.0.1', '::1', 'localhost'].includes(host);
}
