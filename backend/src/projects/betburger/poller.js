// Repeats each enabled feed's BetBurger search, one request at a time, inside
// the request budget, and records everything the test report needs.
//
// Completeness: a response is "full" when it holds a whole page (per_page
// results) or when BetBurger's totalByFilter says more exist. Then the
// poller asks again with excluded_bets[] set to what it already has (there is
// no page parameter in the API). A cycle is "complete" when the last page was
// not full; only then can items missing from it be marked as gone.
import zlib from 'node:zlib';
import { Budget } from './budget.js';
import { KINDS, feedLabel, mergeFeeds, validateBudget, validateFeeds } from './feeds.js';
import { normalize } from './normalize.js';
import { sleep } from './util.js';

const BLOCKING = new Set(['missing', 'invalid', 'payment_required']);

export class Poller {
  constructor({ store, config, fetchImpl = globalThis.fetch, now = () => Date.now(), tickMs = 200 }) {
    this.store = store;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.tickMs = tickMs;
    this.feeds = mergeFeeds(null);
    this.limits = { ...config.defaults };
    this.budget = new Budget(this.limits);
    this.token = config.initialToken || '';
    this.tokenStatus = this.token ? 'unknown' : 'missing';
    this.running = false;
    this.pausedUntil = 0;
    this.backoffMs = 60_000;
    this.state = Object.fromEntries(this.feeds.map(f => [f.id, { nextDueMs: 0 }]));
    this.busy = null;
    this.timer = null;
    this.closed = false;
    this.lastPruneMs = 0;
  }

  // Saved settings and the last hour's requests (so a restart can't overspend the budget).
  async init() {
    const { store } = this;
    this.feeds = mergeFeeds(await store.getSetting('feeds', null));
    this.limits = { ...this.config.defaults, ...(await store.getSetting('budget', {})) };
    this.budget = new Budget(this.limits);
    const t = this.now();
    this.budget.seed(await store.recentRequestTimes(t - 3_600_000), await store.recentResults(t - 60_000));
    this.token = await store.getSetting('token', this.config.initialToken || '');
    this.tokenStatus = this.token ? 'unknown' : 'missing';
    this.running = Boolean(await store.getSetting('running', false));
    this.state = Object.fromEntries(this.feeds.map(f => [f.id, { nextDueMs: 0 }]));
    return this;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
  }

  async shutdown() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = null;
    await this.busy;
  }

  blocked() {
    return BLOCKING.has(this.tokenStatus);
  }

  async setRunning(running) {
    this.running = Boolean(running);
    await this.store.setSetting('running', this.running);
    await this.store.log('info', this.running ? 'Polling started' : 'Polling stopped', this.now());
  }

  async setToken(token) {
    this.token = String(token ?? '').trim();
    this.tokenStatus = this.token ? 'unknown' : 'missing';
    await this.store.setSetting('token', this.token);
    await this.store.log('info', this.token ? 'API token updated' : 'API token removed', this.now());
  }

  async setFeeds(input) {
    this.feeds = validateFeeds(input);
    await this.store.setSetting('feeds', this.feeds);
    for (const f of this.feeds) this.state[f.id] = { ...this.state[f.id], nextDueMs: 0, lastError: null };
    await this.store.log('info', `Feed settings saved (${this.feeds.filter(f => f.enabled).map(feedLabel).join(', ') || 'none enabled'})`, this.now());
  }

  async setBudget(input) {
    this.limits = validateBudget(input);
    this.budget.update(this.limits);
    await this.store.setSetting('budget', this.limits);
    await this.store.log('info', `Budget saved: ${this.limits.maxRequestsPerHour} requests/hour, ${this.limits.maxResultsPerMinute} results/minute`, this.now());
  }

  status() {
    const t = this.now();
    const enabled = this.feeds.filter(f => f.enabled);
    return {
      running: this.running,
      tokenStatus: this.tokenStatus,
      tokenHint: this.token ? `…${this.token.slice(-4)}` : null,
      pausedUntil: this.pausedUntil > t ? this.pausedUntil : null,
      budget: {
        ...this.limits,
        ...this.budget.usage(t),
        minGapMs: this.budget.minGapMs(),
        plannedPerHour: Math.round(enabled.reduce((s, f) => s + 3600 / f.intervalSec, 0)),
      },
      feeds: this.feeds.map(f => {
        const s = this.state[f.id] ?? {};
        return { ...f, label: feedLabel(f), state: { ...s, nextDueInMs: f.enabled ? Math.max(0, (s.nextDueMs ?? 0) - t) : null } };
      }),
    };
  }

  tick() {
    if (this.closed || this.busy || !this.running || this.blocked()) return;
    const t = this.now();
    if (t < this.pausedUntil) return;
    this.maybePruneRaw(t);
    const due = this.feeds
      .filter(f => f.enabled && f.filterIds.length && (this.state[f.id]?.nextDueMs ?? 0) <= t)
      .sort((a, b) => (this.state[a.id]?.nextDueMs ?? 0) - (this.state[b.id]?.nextDueMs ?? 0));
    const feed = due[0];
    if (!feed || !this.budget.canSend(t, Math.min(feed.perPage,this.limits.maxResultsPerMinute))) return;
    this.state[feed.id] = { ...this.state[feed.id], nextDueMs: t + feed.intervalSec * 1000 };
    this.busy = this.runCycle(feed)
      .catch(err => this.store.log('error', `${feedLabel(feed)}: ${err.message}`, this.now()))
      .finally(() => { this.busy = null; });
  }

  maybePruneRaw(t) {
    if (!this.limits.rawRetentionDays || t - this.lastPruneMs < 3_600_000) return;
    this.lastPruneMs = t;
    this.store.pruneRaw(t - this.limits.rawRetentionDays * 86_400_000)
      .then(n => n && this.store.log('info', `Removed ${n} raw responses older than ${this.limits.rawRetentionDays} days`, t))
      .catch(e => this.store.log('error', `Removing old raw responses failed: ${e.message}`, t));
  }

  async waitForBudget(expected, current) {
    for (;;) {
      if (!current() || this.blocked() || expected > this.limits.maxResultsPerMinute) return false;
      const wait = this.budget.waitMs(this.now(), expected);
      if (wait === 0) return true;
      await sleep(Math.min(wait, 1000));
    }
  }

  async runCycle(feed) {
    const token = this.token;
    const feeds = this.feeds;
    const current = () => this.running && !this.closed && this.token===token && this.feeds===feeds;
    const startedMs = this.now();
    const cycleId = await this.store.startCycle(feed.id, startedMs);
    const seen = new Set();
    const exclude = new Set();
    let totalByFilter = null;
    let complete = false;
    let failed = false;
    let requests = 0;
    let last = null;
    let malformed = false;

    for (let seq = 0; seq <= feed.followUps; seq++) {
      const perPage = Math.min(feed.perPage,this.limits.maxResultsPerMinute);
      if (!current() || (seq > 0 && !(await this.waitForBudget(perPage,current))) || !current()) break;
      const res = await this.request({...feed,perPage}, [...exclude]);
      requests++;
      this.budget.recordRequest(res.sentMs);
      const raw = res.text != null ? zlib.gzipSync(res.text) : null;

      if (!res.ok) {
        failed = true;
        await this.store.recordPoll({ seq, ...res, httpStatus: res.status, ok: false }, raw, [], { feedId: feed.id, cycleId });
        if (current()) this.handleError(feed, res);
        last = res;
        break;
      }

      const norm = normalize(feed.kind, res.body, feed.mode);
      this.budget.recordResults(res.receivedMs, norm.received);
      if (norm.invalid) malformed = true;
      let newInCycle = 0;
      for (const it of norm.items) {
        if (!seen.has(it.key)) { seen.add(it.key); newInCycle++; }
        for (const x of it.excludeIds) exclude.add(x);
      }
      if (seq === 0 && norm.totalByFilter !== null) totalByFilter = norm.totalByFilter;
      // BetBurger may return fewer results per request than per_page (its `limit`).
      const pageSize = norm.limit > 0 ? Math.min(perPage, norm.limit) : perPage;
      const pageFull = norm.received >= pageSize;
      const moreByTotal = totalByFilter !== null && seen.size < totalByFilter;
      const fullPage = pageFull || moreByTotal;
      await this.store.recordPoll({
        seq, ...res, httpStatus: res.status, ok: true, error: null,
        received: norm.received, newInCycle, duplicates: norm.duplicates, invalid: norm.invalid,
        totalByFilter: norm.totalByFilter, total: norm.total, fullPage,
      }, raw, norm.items, { feedId: feed.id, cycleId });
      if (current()) this.onSuccess();
      last = { ...res, received: norm.received };

      // A short page means BetBurger had nothing more for this search. If its
      // own total still says more exist, the cycle stays incomplete.
      if (!pageFull) { complete = !moreByTotal && !malformed && current(); break; }
      if (seq > 0 && newInCycle === 0) break; // exclusion brought nothing new; don't spend budget
    }

    let gone = 0;
    if (complete && !failed && current()) gone = await this.store.markGone(feed.id, cycleId, startedMs);
    const finishedMs = this.now();
    await this.store.finishCycle(cycleId, { finishedMs, requests, uniqueItems: seen.size, totalByFilter, complete, failed });
    this.state[feed.id] = {
      ...this.state[feed.id],
      lastCycleMs: startedMs,
      lastStatus: failed ? 'error' : 'ok',
      lastHttp: last?.status ?? null,
      lastError: failed ? last?.error ?? 'error' : null,
      lastUnique: seen.size,
      lastTotalByFilter: totalByFilter,
      lastComplete: complete,
      lastRequests: requests,
      lastGone: gone,
      cycles: (this.state[feed.id]?.cycles ?? 0) + 1,
    };
  }

  onSuccess() {
    this.tokenStatus = 'ok';
    this.backoffMs = 60_000;
  }

  handleError(feed, res) {
    const t = this.now();
    const label = feedLabel(feed);
    if (res.status === 401) {
      this.tokenStatus = 'invalid';
      this.store.log('error', 'BetBurger rejected the API token (401). Paste the current token from My Account → API.', t);
    } else if (res.status === 402) {
      this.tokenStatus = 'payment_required';
      this.store.log('error', 'BetBurger says payment is required (402). Check the API subscription.', t);
    } else if (res.status === 429) {
      this.pausedUntil = t + this.backoffMs;
      this.store.log('warn', `Rate limit (429) on ${label}. Pausing all requests for ${Math.round(this.backoffMs / 1000)} s.`, t);
      this.backoffMs = Math.min(this.backoffMs * 2, 15 * 60_000);
    } else if (res.status === 400) {
      this.state[feed.id].nextDueMs = t + feed.intervalSec * 4000;
      this.store.log('error', `${label}: BetBurger refused the request (400): ${res.error}. Check the filter IDs.`, t);
    } else {
      this.store.log('warn', `${label}: ${res.error}`, t);
    }
  }

  // Never log or store the request: its body carries the token.
  async request(feed, excludeIds) {
    const base = feed.mode === 'live' ? this.config.liveUrl : this.config.prematchUrl;
    const params = new URLSearchParams();
    params.append('access_token', this.token);
    for (const f of feed.filterIds) params.append('search_filter[]', String(f));
    params.append('per_page', String(feed.perPage));
    if (feed.sortBy) params.append('sort_by', feed.sortBy);
    for (const b of feed.bookmakers) params.append('bookmakers2[]', String(b));
    for (const a of feed.eventArbTypes) params.append('event_arb_types[]', String(a));
    for (const x of excludeIds) params.append('excluded_bets[]', x);

    const token = this.token;
    const scrub = s => (s && token ? String(s).split(token).join('[token]') : s);
    const sentMs = this.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.config.requestTimeoutMs);
    try {
      const r = await this.fetchImpl(base + KINDS[feed.kind].path, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: params.toString(),
        signal: ctrl.signal,
      });
      const text = scrub(await r.text());
      const receivedMs = this.now();
      let body = null;
      try { body = JSON.parse(text); } catch { /* reported below */ }
      // A JSON error object, missing results or a malformed page is not a
      // successful empty search. It must never retire prior opportunities.
      const results = feed.kind === 'arbs' ? body?.arbs : body?.valuebets;
      const ok = r.ok && Array.isArray(results) && !body.error && body.success!==false &&
        (feed.kind!=='arbs' || results.length===0 || Array.isArray(body.bets));
      return {
        sentMs, receivedMs, durationMs: receivedMs - sentMs, status: r.status, ok, body, text,
        bytes: Buffer.byteLength(text ?? ''), httpDate: r.headers.get('date'),
        error: ok ? null : scrub(body?.message ? `HTTP ${r.status}: ${body.message}` : r.ok ? 'Invalid search response' : `HTTP ${r.status}`),
      };
    } catch (e) {
      const receivedMs = this.now();
      return {
        sentMs, receivedMs, durationMs: receivedMs - sentMs, status: null, ok: false, body: null, text: null, bytes: 0, httpDate: null,
        error: e.name === 'AbortError' ? `Timeout after ${this.config.requestTimeoutMs} ms` : scrub(`Network error: ${e.cause?.code || e.message}`),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
