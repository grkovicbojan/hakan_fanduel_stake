import assert from 'node:assert/strict';
import test from 'node:test';
import { basicAuth } from '../src/auth.js';

function call(mw, ip, password) {
  const req = { ip, headers: password == null ? {} : { authorization: `Basic ${Buffer.from(`any:${password}`).toString('base64')}` } };
  const res = { code: 200, headers: {}, set(k, v) { if (typeof k === 'string') this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, send() { return this; } };
  let passed = false;
  mw(req, res, () => { passed = true; });
  return passed ? 'ok' : res.code;
}

test('right password passes, wrong one is refused, ten wrong guesses lock the address out', () => {
  let t = 0;
  const mw = basicAuth('s3cret', () => t);
  assert.equal(call(mw, '1.1.1.1', null), 401);
  assert.equal(call(mw, '1.1.1.1', 's3cret'), 'ok');
  for (let i = 0; i < 10; i++) assert.equal(call(mw, '1.1.1.1', 'guess'), 401);
  assert.equal(call(mw, '1.1.1.1', 's3cret'), 429);
  assert.equal(call(mw, '2.2.2.2', 's3cret'), 'ok');
  t = 16 * 60_000;
  assert.equal(call(mw, '1.1.1.1', 's3cret'), 'ok');
});
