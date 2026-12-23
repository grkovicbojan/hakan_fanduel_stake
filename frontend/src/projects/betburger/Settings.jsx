import { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import DataTable from '../../common/DataTable.jsx';

const list = v => (Array.isArray(v) ? v.join(', ') : v);

function BookmakerLookup() {
  const [all, setAll] = useState([]);
  const [q, setQ] = useState('');
  useEffect(() => { api.bookmakers().then(setAll).catch(() => {}); }, []);
  const hits = useMemo(() => (q.trim() ? all.filter(b => b.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 20) : []), [all, q]);
  return (
    <div>
      <input className="lookup" placeholder="Find a bookmaker ID, e.g. betano" value={q} onChange={e => setQ(e.target.value)} />
      {hits.length > 0 && <p className="small">{hits.map(b => `${b.name} = ${b.id}`).join(' · ')}</p>}
    </div>
  );
}

export default function Settings({ refresh }) {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    api.settings().then(d => setData({ ...d, feeds: d.feeds.map(f => ({ ...f, filterIds: list(f.filterIds), bookmakers: list(f.bookmakers), eventArbTypes: list(f.eventArbTypes) })) }))
      .catch(e => setMsg(e.message));
  }, []);

  if (!data) return <p className="muted">{msg ?? 'Loading…'}</p>;

  const setFeed = (id, k, v) => setData({ ...data, feeds: data.feeds.map(f => (f.id === id ? { ...f, [k]: v } : f)) });
  const setBudget = (k, v) => setData({ ...data, budget: { ...data.budget, [k]: v } });

  const save = async () => {
    try {
      await api.saveSettings({ feeds: data.feeds, budget: data.budget });
      setMsg('Saved.');
      refresh();
    } catch (e) {
      setMsg(e.message);
    }
  };

  return (
    <>
      <section className="card">
        <h2>Feeds</h2>
        <p className="muted small">
          Create the searches on betburger.com first (Multifilters): Valuebets V2 with Reference Odds = Pinnacle (no-vig) and your
          Betano/Stoiximan as the bookmaker, and surebets between Pinnacle and Betano/Stoiximan. Put each filter's ID here.
          "Bookmakers" overrides the filter's bookmaker list (BetBurger's bookmakers2[]); leave it empty to use the filter's.
          IDs: Pinnacle 1, Stoiximan 76, BetanoPE 729, BetanoPT 798.
        </p>
        <BookmakerLookup />
        <DataTable rows={data.feeds} rowKey={f => f.id} className="form-table" noun="feeds" columns={[
          { key: 'label', label: 'Feed' },
          { key: 'enabled', label: 'On', text: f => (f.enabled ? 'yes' : 'no'),
            render: f => <input type="checkbox" checked={f.enabled} onChange={e => setFeed(f.id, 'enabled', e.target.checked)} /> },
          { key: 'filterIds', label: 'BetBurger filter IDs', render: f => <input value={f.filterIds} onChange={e => setFeed(f.id, 'filterIds', e.target.value)} placeholder="e.g. 123456" /> },
          { key: 'bookmakers', label: 'Bookmakers', render: f => <input value={f.bookmakers} onChange={e => setFeed(f.id, 'bookmakers', e.target.value)} placeholder="from filter" /> },
          { key: 'eventArbTypes', label: 'Market types (1–10)', render: f => <input value={f.eventArbTypes} onChange={e => setFeed(f.id, 'eventArbTypes', e.target.value)} placeholder="all" /> },
          { key: 'intervalSec', label: 'Every (s)', value: f => Number(f.intervalSec),
            render: f => <input type="number" min="1" value={f.intervalSec} onChange={e => setFeed(f.id, 'intervalSec', e.target.value)} /> },
          { key: 'perPage', label: 'Per request (≤30)', value: f => Number(f.perPage),
            render: f => <input type="number" min="1" max="30" value={f.perPage} onChange={e => setFeed(f.id, 'perPage', e.target.value)} /> },
          { key: 'followUps', label: 'Follow-ups', value: f => Number(f.followUps),
            render: f => <input type="number" min="0" max="10" value={f.followUps} onChange={e => setFeed(f.id, 'followUps', e.target.value)} /> },
          { key: 'sortBy', label: 'Sort',
            render: f => <select value={f.sortBy} onChange={e => setFeed(f.id, 'sortBy', e.target.value)}>{data.sorts[f.kind].map(x => <option key={x}>{x}</option>)}</select> },
        ]} />
        <p className="muted small">
          Market types: 1 1X2, 2 Handicaps, 3 Totals, 4 Individual totals, 5 Statistics, 6 Additionals, 7 Game winner, 8 Corners, 9 Cards, 10 Players.
          Follow-ups: when a page comes back full, ask again excluding what was received (the API has no page parameter).
        </p>
      </section>

      <section className="card">
        <h2>Budget</h2>
        <div className="grid">
          <label>Max requests per hour
            <input type="number" min="1" value={data.budget.maxRequestsPerHour} onChange={e => setBudget('maxRequestsPerHour', e.target.value)} />
          </label>
          <label>Max results per minute
            <input type="number" min="1" value={data.budget.maxResultsPerMinute} onChange={e => setBudget('maxResultsPerMinute', e.target.value)} />
          </label>
          <label>Keep raw responses (days, 0 = all)
            <input type="number" min="0" value={data.budget.rawRetentionDays} onChange={e => setBudget('rawRetentionDays', e.target.value)} />
          </label>
        </div>
        <p className="muted small">
          Use 800 for a Prematch plan or 2,000 for a Live plan (BetBurger terms 2.13) unless BetBurger confirms in writing that the API
          has a different limit. Going over can block the account with no refund.
        </p>
      </section>

      <div className="row">
        <button className="primary" onClick={save}>Save settings</button>
        {msg && <span className={msg === 'Saved.' ? 'muted' : 'bad-text'}>{msg}</span>}
      </div>
    </>
  );
}
