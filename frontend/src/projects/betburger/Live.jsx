import { useEffect, useState } from 'react';
import { api } from './api.js';
import DataTable from '../../common/DataTable.jsx';
import { duration, odds, pct, utc } from '../../common/format.js';

const isUrl = s => typeof s === 'string' && /^https?:\/\//.test(s);
const openLink = link => (isUrl(link) ? <a href={link} target="_blank" rel="noreferrer noopener">open</a> : '');

const LEG_COLUMNS = [
  { key: 'bookmaker', label: 'Leg' },
  { key: 'market', label: 'Market' },
  { key: 'odds', label: 'Odds', text: l => odds(l.odds) },
  { key: 'updatedMs', label: 'Updated (BetBurger)', text: l => utc(l.updatedMs) },
  { key: 'link', label: 'Link', sort: false, filter: false, render: l => openLink(l.link) },
];

const CHANGE_COLUMNS = [
  { key: 'at_ms', label: 'Time', text: c => utc(c.at_ms) },
  { key: 'percent', label: '%', text: c => pct(c.percent) },
  { key: 'target_odds', label: 'Odds', text: c => odds(c.target_odds) },
  { key: 'reference_odds', label: 'Reference', text: c => odds(c.reference_odds) },
];

// "Seen for" and "Created" are sorted and filtered in seconds.
const liveColumns = now => [
  { key: 'type', label: 'Type', value: o => `${o.mode === 'live' ? 'Live' : 'Pre'} ${o.kind === 'arbs' ? 'surebet' : 'valuebet'}` },
  { key: 'sport', label: 'Sport' },
  { key: 'eventName', label: 'Event', text: o => `${o.eventName ?? ''} ${o.league ?? ''}`,
    render: o => <>{o.eventName}<div className="muted small">{o.league}</div></> },
  { key: 'market', label: 'Market' },
  { key: 'targetBookmaker', label: 'Bookmaker' },
  { key: 'targetOdds', label: 'Odds', text: o => odds(o.targetOdds) },
  { key: 'reference', label: 'Reference', value: o => o.referenceOdds, text: o => `${o.referenceBookmaker} ${odds(o.referenceOdds)}` },
  { key: 'percentLast', label: '%', text: o => pct(o.percentLast) },
  { key: 'seen', label: 'Seen for', value: o => (now - o.firstSeenMs) / 1000, text: o => duration(now - o.firstSeenMs) },
  { key: 'created', label: 'Created at BetBurger', value: o => (o.bbCreatedMs ? (now - o.bbCreatedMs) / 1000 : null),
    text: o => (o.bbCreatedMs ? `${duration(now - o.bbCreatedMs)} ago` : '–') },
  { key: 'link', label: 'Link', sort: false, filter: false, render: o => openLink(o.link) },
];

function Details({ itemKey, onClose }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    let active=true;
    setD(null);
    api.opportunity(itemKey).then(data=>{if (active) setD(data);}).catch(e=>{if (active) setD({ error: e.message });});
    return ()=>{active=false;};
  }, [itemKey]);
  if (!d) return null;
  if (d.error) return <section className="card"><p className="bad-text">{d.error}</p></section>;
  return (
    <section className="card">
      <div className="row between"><h2>{d.eventName}</h2><button onClick={onClose}>Close</button></div>
      <p className="muted">{d.sport} · {d.league} · starts {utc(d.eventStartMs)} · BetBurger ID {d.key}</p>
      {d.legs ? (
        <DataTable rows={d.legs} rowKey={l => l.betId} columns={LEG_COLUMNS} noun="legs" />
      ) : (
        <p>
          {d.market}: {d.targetBookmaker} {odds(d.targetOdds)} against {d.referenceBookmaker}'s fair price {odds(d.referenceOdds)} ·
          {' '}{pct(d.percentLast)} · created at BetBurger {utc(d.bbCreatedMs)} · updated {utc(d.bbUpdatedMs)}
        </p>
      )}
      <h3>Changes seen</h3>
      <DataTable rows={d.changes} columns={CHANGE_COLUMNS} noun="changes" initialSort={{ key: 'at_ms', dir: -1 }} />
      <details><summary>Raw fields</summary><pre>{JSON.stringify(d.snapshot, null, 2)}</pre></details>
    </section>
  );
}

export default function Live({ feeds }) {
  const [feed, setFeed] = useState('');
  const [items, setItems] = useState([]);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive=true, pending=false;
    setItems([]);
    setSelected(null);
    const load = async () => {
      if (pending) return;
      pending=true;
      try {
        const r = await api.opportunities({ state: 'open', feed, limit: 2000 });
        if (alive) { setItems(r.items); setError(null); setNow(Date.now()); }
      } catch (e) {
        if (alive) {setItems([]);setError(e.message);}
      } finally {pending=false;}
    };
    load();
    const t = setInterval(load, 3000);
    return () => { alive = false; clearInterval(t); };
  }, [feed]);

  return (
    <>
      {selected && <Details itemKey={selected} onClose={() => setSelected(null)} />}
      <section className="card">
        <div className="row between">
          <h2>Open opportunities</h2>
          <span className="muted small">Refreshes every 3 s</span>
        </div>
        {error && <p className="bad-text">{error}</p>}
        <p className="muted small">
          Valuebets: "Reference" is Pinnacle's price with the margin removed (BetBurger's fair price). Surebets: "Reference" is the
          Pinnacle leg's actual price. "Seen for" counts from the first time this tool received it. Click a column name to sort; type
          under it to filter (for numbers: {'>1, <2'}; times in seconds). Click a row for its details.
        </p>
        <DataTable rows={items} rowKey={o => o.key} columns={liveColumns(now)} empty="Nothing open right now." noun="opportunities"
          initialSort={{ key: 'percentLast', dir: -1 }}
          toolbar={(
            <select value={feed} onChange={e => setFeed(e.target.value)} aria-label="Feed">
              <option value="">All feeds</option>
              {feeds.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          )}
          rowClass={o => (selected === o.key ? 'selected clickable' : 'clickable')} onRowClick={o => setSelected(o.key)} />
      </section>
    </>
  );
}
