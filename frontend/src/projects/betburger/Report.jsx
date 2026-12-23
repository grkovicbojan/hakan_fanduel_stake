import { useEffect, useState } from 'react';
import { api, exportUrl } from './api.js';
import DataTable from '../../common/DataTable.jsx';
import { int, pct, seconds, share, utc } from '../../common/format.js';

const PRESETS = [
  ['1h', 'Last hour', 3_600_000],
  ['24h', 'Last 24 hours', 86_400_000],
  ['7d', 'Last 7 days', 7 * 86_400_000],
  ['all', 'Everything', null],
];

const ms = x => (x == null ? '–' : `${Math.round(x)} ms`);

// One row per measure. Each row keeps its own unit (ms, seconds, %).
const statCell = k => ({ key: k, value: r => r.s?.[k], text: r => (r.s?.count ? r.fmt(r.s[k]) : '–') });
const STAT_COLUMNS = [
  { key: 'label', label: 'Measure' },
  { key: 'count', label: 'Count', value: r => r.s?.count ?? null, text: r => (r.s?.count ? int(r.s.count) : 'not measured') },
  { ...statCell('avg'), label: 'Average' },
  { ...statCell('p50'), label: 'Median' },
  { ...statCell('p95'), label: 'P95' },
  { ...statCell('p99'), label: 'P99' },
  { ...statCell('max'), label: 'Max' },
];

const TOP_COLUMNS = [{ key: 'name', label: 'Name' }, { key: 'count', label: 'Count' }];

function Top({ title, list }) {
  return (
    <div>
      <h4>{title}</h4>
      <DataTable rows={list} rowKey={x => x.name} columns={TOP_COLUMNS} pageSize={10} initialSort={{ key: 'count', dir: -1 }} />
    </div>
  );
}

const GAP_COLUMNS = [
  { key: 'from', label: 'From' },
  { key: 'to', label: 'To' },
  { key: 'seconds', label: 'Length (s)', text: g => seconds(g.seconds) },
];

const EVENT_COLUMNS = [{ key: 'at', label: 'Time' }, { key: 'level', label: 'Level' }, { key: 'message', label: 'Message' }];

function Feed({ f }) {
  if (!f.requests.total) return <section className="card"><h3>{f.label}</h3><p className="muted">No requests in this period.</p></section>;
  return (
    <section className="card">
      <h3>{f.label}</h3>
      <div className="kpis">
        <div><b>{share(f.requests.successRate)}</b><span>requests OK ({int(f.requests.ok)} of {int(f.requests.total)})</span></div>
        <div><b>{share(f.cycles.completeRate)}</b><span>searches complete ({int(f.cycles.incomplete)} incomplete)</span></div>
        <div><b>{int(f.opportunities.unique)}</b><span>opportunities ({f.opportunities.perHour.toFixed(1)}/hour)</span></div>
        <div><b>{share(f.availability.coveredShare)}</b><span>time without gaps ({f.availability.gapCount} gaps)</span></div>
      </div>
      <DataTable rows={[
        { label: 'API response time', s: f.responseTimeMs, fmt: ms },
        { label: 'Age when first received (since BetBurger created it)', s: f.timing.ageAtFirstSightSec, fmt: seconds },
        { label: "Time since BetBurger's last update, when first received", s: f.timing.freshnessAtFirstSightSec, fmt: seconds },
        { label: 'Observed lifetime (confirmed gone)', s: f.timing.lifetimeSec, fmt: seconds },
        { label: 'Percent when first seen', s: f.opportunities.percentAtFirstSight, fmt: x => pct(x) },
        { label: 'Missing per incomplete search (BetBurger total minus received)', s: f.cycles.knownMissingPerIncompleteCycle, fmt: int },
      ]} rowKey={r => r.label} columns={STAT_COLUMNS} noun="measures" />
      <p className="small">
        Follow-up requests: {int(f.cycles.followUpRequests)}, which brought {int(f.cycles.followUpNewItems)} new and{' '}
        {int(f.cycles.followUpRepeats)} repeated items · seen in one request only: {int(f.timing.seenOnce)} ({share(f.timing.seenOnceShare)} of confirmed gone) ·
        duplicates in responses: {int(f.quality.duplicatesInResponses)} · invalid records: {int(f.quality.invalidRecords)} ·
        percent-check mismatches: {int(f.quality.percentCheckMismatches)} · reappeared after gone: {int(f.opportunities.reappeared)}
      </p>
      {f.requests.errors.length > 0 && (
        <p className="small">Errors: {f.requests.errors.map(e => `${e.name} × ${e.count}`).join(', ')}</p>
      )}
      <div className="three">
        <Top title="By sport" list={f.opportunities.bySport} />
        <Top title="By market" list={f.opportunities.byMarket} />
        <Top title="By bookmaker" list={f.opportunities.byBookmaker} />
      </div>
      {f.availability.gaps.length > 0 && (
        <details>
          <summary>Gaps longer than {f.availability.gapThresholdSec} s ({f.availability.gapCount})</summary>
          <DataTable rows={f.availability.gaps} rowKey={g => g.from} columns={GAP_COLUMNS} noun="gaps" />
        </details>
      )}
    </section>
  );
}

export default function Report() {
  const [preset, setPreset] = useState('24h');
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [range, setRange] = useState(null);

  const load = async p => {
    const span = PRESETS.find(x => x[0] === p)[2];
    const to = Date.now();
    const r = { from: span ? to - span : 0, to };
    setRange(r);
    try {
      setReport(await api.report(r));
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => { load(preset); }, [preset]);

  return (
    <>
      <section className="card">
        <div className="row">
          {PRESETS.map(([id, label]) => (
            <button key={id} className={preset === id ? 'primary' : ''} onClick={() => setPreset(id)}>{label}</button>
          ))}
          <button onClick={() => load(preset)}>Refresh</button>
        </div>
        {report && (
          <p className="muted">
            {report.window.from} → {report.window.to} (UTC){report.meta.mock && <b className="warn-text"> · MOCK DATA, not real</b>}
            {' '}· clock NTP-synchronised: {report.meta.clock?.ntpSynchronized}
          </p>
        )}
        {range && (
          <div className="row">
            <span>Download:</span>
            <a href={exportUrl('report.json', range)}>report (JSON)</a>
            <a href={exportUrl('opportunities.csv', range)}>opportunities (CSV)</a>
            <a href={exportUrl('requests.csv', range)}>requests (CSV)</a>
            <a href={exportUrl('spot-checks.csv', range)}>spot checks (CSV)</a>
          </div>
        )}
        <p className="muted small">BetBurger's terms allow API data for the account holder's own use only. Don't pass these files to anyone else without BetBurger's written permission.</p>
        {error && <p className="bad-text">{error}</p>}
      </section>

      {report && (
        <>
          <section className="card">
            <h3>Spot checks (manual comparison with the websites)</h3>
            <div className="kpis">
              <div><b>{int(report.spotChecks.total)}</b><span>checks</span></div>
              <div><b>{int(report.spotChecks.shouldShow)}</b><span>above Pinnacle's fair price (BetBurger should show)</span></div>
              <div><b>{int(report.spotChecks.notShown)}</b><span>of those not shown</span></div>
              <div><b>{share(report.spotChecks.missRate)}</b><span>estimated miss rate</span></div>
            </div>
            <p className="small muted">
              {report.spotChecks.unsure} unsure · {report.spotChecks.aboveOnlyShownPrice} above Pinnacle's shown price but not its fair price ·{' '}
              {report.spotChecks.shownWithoutValue} shown by BetBurger although the check found no value
            </p>
          </section>
          {report.feeds.map(f => <Feed key={f.id} f={f} />)}
          <section className="card">
            <details>
              <summary>How each number is measured</summary>
              <dl>{Object.entries(report.definitions).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            </details>
            <details>
              <summary>
                Events in this period ({report.eventsTotal ?? report.events.length}
                {report.eventsTotal > report.events.length ? `; the newest ${report.events.length} are listed` : ''})
              </summary>
              <DataTable rows={report.events} rowClass={e => `event ${e.level}`} columns={EVENT_COLUMNS} noun="events" />
            </details>
          </section>
        </>
      )}
    </>
  );
}
