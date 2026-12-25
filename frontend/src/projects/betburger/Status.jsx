import { useState } from 'react';
import { api } from './api.js';
import DataTable from '../../common/DataTable.jsx';
import { ago, bytes, duration, int, utc } from '../../common/format.js';

const TOKEN_TEXT = {
  missing: 'No token',
  unknown: 'Not used yet',
  ok: 'Accepted',
  invalid: 'Rejected (401)',
  payment_required: 'Payment required (402)',
};

function TokenForm({ status, refresh }) {
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState(null);
  const save = async e => {
    e.preventDefault();
    try {
      await api.setToken(token);
      setToken('');
      setMsg('Saved.');
      refresh();
    } catch (err) {
      setMsg(err.message);
    }
  };
  return (
    <form onSubmit={save} className="row">
      <input type="password" autoComplete="off" placeholder="Paste API token from BetBurger → My Account → API" value={token}
        onChange={e => setToken(e.target.value)} />
      <button type="submit" disabled={!token.trim()}>Save token</button>
      <span className="muted">
        Current: {status.tokenHint ?? 'none'} · {TOKEN_TEXT[status.tokenStatus] ?? status.tokenStatus}
        {msg && ` · ${msg}`}
      </span>
    </form>
  );
}

const resultText = s => (s.lastStatus === 'error' ? s.lastError : s.lastStatus ? `OK (${s.lastRequests} request${s.lastRequests === 1 ? '' : 's'})` : '');
const completeText = s => (s.lastComplete == null || s.lastStatus === 'error' ? '' : s.lastComplete ? 'yes' : 'no, more existed');

const feedColumns = serverTime => [
  { key: 'label', label: 'Feed' },
  { key: 'enabled', label: 'On', text: f => (f.enabled ? 'yes' : 'no') },
  { key: 'filterIds', label: 'Filter IDs', value: f => f.filterIds.join(', '), render: f => f.filterIds.join(', ') || '–' },
  { key: 'last', label: 'Last search', value: f => f.state?.lastCycleMs, render: f => (f.state?.lastCycleMs ? ago(f.state.lastCycleMs, serverTime) : '–') },
  { key: 'result', label: 'Result', value: f => resultText(f.state ?? {}), render: f => resultText(f.state ?? {}) || '–',
    className: f => (f.state?.lastStatus === 'error' ? 'bad-text' : '') },
  { key: 'received', label: 'Received / BetBurger total', value: f => f.state?.lastUnique,
    render: f => `${f.state?.lastUnique ?? '–'}${f.state?.lastTotalByFilter != null ? ` / ${f.state.lastTotalByFilter}` : ''}` },
  { key: 'complete', label: 'Complete', value: f => completeText(f.state ?? {}), render: f => completeText(f.state ?? {}) || '–',
    className: f => (completeText(f.state ?? {}).startsWith('no') ? 'warn-text' : '') },
  { key: 'next', label: 'Next in (s)', value: f => (f.enabled && f.state?.nextDueInMs != null ? f.state.nextDueInMs / 1000 : null),
    render: f => (f.enabled ? duration(f.state?.nextDueInMs) : '–') },
];

const EVENT_COLUMNS = [
  { key: 'atMs', label: 'Time', text: e => utc(e.atMs) },
  { key: 'level', label: 'Level' },
  { key: 'message', label: 'Message' },
];

export default function Status({ status, refresh }) {
  if (!status) return <p className="muted">Loading…</p>;
  const { budget } = status;
  const toggle = async () => {
    await api.setRunning(!status.running);
    refresh();
  };
  return (
    <>
      <section className="card">
        <h2>Control</h2>
        <div className="row">
          <button className={status.running ? 'danger' : 'primary'} onClick={toggle}>
            {status.running ? 'Stop polling' : 'Start polling'}
          </button>
          <span className="muted">Server time {utc(status.serverTime)} · clock NTP-synchronised: {status.clock?.ntpSynchronized ?? 'unknown'}</span>
        </div>
        <TokenForm status={status} refresh={refresh} />
        <p className="muted small">
          BetBurger issues a new token with every session, and logging in on the website from another device can end this one.
          If requests start failing with 401, paste the new token here.
        </p>
      </section>

      <section className="card">
        <h2>Request budget</h2>
        <div className="kpis">
          <div><b>{int(budget.requestsLastHour)}</b> / {int(budget.maxRequestsPerHour)}<span>requests in the last hour</span></div>
          <div><b>{int(budget.resultsLastMinute)}</b> / {int(budget.maxResultsPerMinute)}<span>results in the last minute</span></div>
          <div><b>{duration(budget.minGapMs)}</b><span>minimum gap between requests</span></div>
          <div><b>{int(budget.plannedPerHour)}</b><span>requests/hour the intervals ask for</span></div>
        </div>
        <p className="muted small">
          BetBurger's terms (2.13) allow 800 requests/hour on a Prematch plan and 2,000 on a Live plan; going over can block the account
          with no refund. Their API page says up to 1,800 results per minute. The tool never goes over the limits set in Settings.
        </p>
      </section>

      <section className="card">
        <h2>Feeds</h2>
        <DataTable rows={status.feeds} rowKey={f => f.id} columns={feedColumns(status.serverTime)} noun="feeds" />
      </section>

      <section className="card">
        <h2>Data</h2>
        <p>
          {status.db ? <>{int(status.db.polls)} requests · {int(status.db.opportunities)} opportunities · {int(status.db.spotChecks)} spot checks ·
          database {bytes(status.db.bytes)} · first request {utc(status.db.firstPollMs)} · Updated every 30s</> : "Reading database totals…"}
        </p>
      </section>

      <section className="card">
        <h2>Recent events</h2>
        <DataTable rows={status.events} pageSize={10} rowClass={e => `event ${e.level}`} columns={EVENT_COLUMNS} noun="events" />
      </section>
    </>
  );
}
