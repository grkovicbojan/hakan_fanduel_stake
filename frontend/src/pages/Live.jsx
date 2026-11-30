import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { duration, odds, pct, utc } from '../format.js';

const isUrl = s => typeof s === 'string' && /^https?:\/\//.test(s);

function Details({ itemKey, onClose }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    api.opportunity(itemKey).then(setD).catch(e => setD({ error: e.message }));
  }, [itemKey]);
  if (!d) return null;
  if (d.error) return <section className="card"><p className="bad-text">{d.error}</p></section>;
  return (
    <section className="card">
      <div className="row between"><h2>{d.eventName}</h2><button onClick={onClose}>Close</button></div>
      <p className="muted">{d.sport} · {d.league} · starts {utc(d.eventStartMs)} · BetBurger ID {d.key}</p>
      {d.legs ? (
        <table>
          <thead><tr><th>Leg</th><th>Market</th><th>Odds</th><th>Updated (BetBurger)</th><th></th></tr></thead>
          <tbody>
            {d.legs.map(l => (
              <tr key={l.betId}>
                <td>{l.bookmaker}</td><td>{l.market}</td><td>{odds(l.odds)}</td><td>{utc(l.updatedMs)}</td>
                <td>{isUrl(l.link) ? <a href={l.link} target="_blank" rel="noreferrer noopener">open</a> : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>
          {d.market}: {d.targetBookmaker} {odds(d.targetOdds)} against {d.referenceBookmaker}'s fair price {odds(d.referenceOdds)} ·
          {' '}{pct(d.percentLast)} · created at BetBurger {utc(d.bbCreatedMs)} · updated {utc(d.bbUpdatedMs)}
        </p>
      )}
      <h3>Changes seen</h3>
      <table>
        <thead><tr><th>Time</th><th>%</th><th>Odds</th><th>Reference</th></tr></thead>
        <tbody>
          {d.changes.map((c, i) => (
            <tr key={i}><td>{utc(c.at_ms)}</td><td>{pct(c.percent)}</td><td>{odds(c.target_odds)}</td><td>{odds(c.reference_odds)}</td></tr>
          ))}
        </tbody>
      </table>
      <details><summary>Raw fields</summary><pre>{JSON.stringify(d.snapshot, null, 2)}</pre></details>
    </section>
  );
}

export default function Live({ feeds }) {
  const [feed, setFeed] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await api.opportunities({ state: 'open', feed, q });
        if (alive) { setItems(r.items); setError(null); setNow(Date.now()); }
      } catch (e) {
        if (alive) setError(e.message);
      }
    };
    load();
    const t = setInterval(load, 3000);
    return () => { alive = false; clearInterval(t); };
  }, [feed, q]);

  return (
    <>
      {selected && <Details itemKey={selected} onClose={() => setSelected(null)} />}
      <section className="card">
        <div className="row">
          <select value={feed} onChange={e => setFeed(e.target.value)}>
            <option value="">All feeds</option>
            {feeds.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <input placeholder="Search event, league or market" value={q} onChange={e => setQ(e.target.value)} />
          <span className="muted">{items.length} open now · refreshes every 3 s</span>
        </div>
        {error && <p className="bad-text">{error}</p>}
        <p className="muted small">
          Valuebets: "Reference" is Pinnacle's price with the margin removed (BetBurger's fair price). Surebets: "Reference" is the
          Pinnacle leg's actual price. "Seen for" counts from the first time this tool received it.
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Type</th><th>Sport</th><th>Event</th><th>Market</th><th>Bookmaker</th><th>Odds</th><th>Reference</th><th>%</th><th>Seen for</th><th>Created at BetBurger</th><th></th></tr>
            </thead>
            <tbody>
              {items.map(o => (
                <tr key={o.key} className={selected === o.key ? 'selected' : ''} onClick={() => setSelected(o.key)}>
                  <td>{o.mode === 'live' ? 'Live' : 'Pre'} {o.kind === 'arbs' ? 'surebet' : 'valuebet'}</td>
                  <td>{o.sport}</td>
                  <td>{o.eventName}<div className="muted small">{o.league}</div></td>
                  <td>{o.market}</td>
                  <td>{o.targetBookmaker}</td>
                  <td>{odds(o.targetOdds)}</td>
                  <td>{o.referenceBookmaker} {odds(o.referenceOdds)}</td>
                  <td>{pct(o.percentLast)}</td>
                  <td>{duration(now - o.firstSeenMs)}</td>
                  <td>{o.bbCreatedMs ? `${duration(now - o.bbCreatedMs)} ago` : '–'}</td>
                  <td>{isUrl(o.link) ? <a href={o.link} target="_blank" rel="noreferrer noopener">open</a> : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
