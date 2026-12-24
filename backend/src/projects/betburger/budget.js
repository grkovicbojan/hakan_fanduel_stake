// Keeps the tool under BetBurger's limits. Requests are spread evenly
// (one every 3600/maxPerHour seconds) and capped per rolling hour; results are
// capped per rolling minute. Going over the terms' limit can get the account
// blocked without a refund (terms 2.13), so this errs on the safe side.
const HOUR = 3_600_000;
const MINUTE = 60_000;

export class Budget {
  constructor(limits) {
    this.requests = [];
    this.results = [];
    this.update(limits);
  }

  update({ maxRequestsPerHour, maxResultsPerMinute }) {
    this.maxRequestsPerHour = maxRequestsPerHour;
    this.maxResultsPerMinute = maxResultsPerMinute;
  }

  // Restores the last hour after a restart, so a restart can't double the rate.
  seed(requestTimes, resultEntries) {
    this.requests = [...requestTimes].sort((a, b) => a - b);
    this.results = [...resultEntries].sort((a, b) => a.at - b.at);
  }

  minGapMs() {
    return Math.ceil(HOUR / this.maxRequestsPerHour);
  }

  prune(t) {
    while (this.requests.length && this.requests[0] <= t - HOUR) this.requests.shift();
    while (this.results.length && this.results[0].at <= t - MINUTE) this.results.shift();
  }

  waitMs(t, expectedResults) {
    this.prune(t);
    if (!Number.isSafeInteger(expectedResults) || expectedResults < 0 || expectedResults > this.maxResultsPerMinute) return Infinity;
    let wait = 0;
    if (this.requests.length >= this.maxRequestsPerHour) wait = Math.max(wait, this.requests[this.requests.length - this.maxRequestsPerHour] + HOUR - t);
    const last = this.requests[this.requests.length - 1];
    if (last !== undefined) wait = Math.max(wait, last + this.minGapMs() - t);
    let sum = this.results.reduce((s, r) => s + r.n, 0);
    for (const r of this.results) {
      if (sum + expectedResults <= this.maxResultsPerMinute) break;
      sum -= r.n;
      wait = Math.max(wait, r.at + MINUTE - t);
    }
    return Math.max(0, wait);
  }

  canSend(t, expectedResults) {
    return this.waitMs(t, expectedResults) === 0;
  }

  recordRequest(t) {
    this.requests.push(t);
  }

  recordResults(t, n) {
    if (n > 0) this.results.push({ at: t, n });
  }

  usage(t) {
    this.prune(t);
    return { requestsLastHour: this.requests.length, resultsLastMinute: this.results.reduce((s, r) => s + r.n, 0) };
  }
}
