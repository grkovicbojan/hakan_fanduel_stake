import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { fairPrice, odds, pct, utc } from '../format.js';

const EXPECTED = {
  valuebet: 'Above Pinnacle fair price: BetBurger should show it',
  above_pinnacle_only: 'Above Pinnacle\'s shown price only (not its fair price)',
  none: 'Not above Pinnacle',
};

const blank = () => ({
  mode: 'prematch', sport: '', event: '', market: '', pinnacleOdds: '', pinnacleOtherOdds: '', softBookmaker: 'Stoiximan',
  softOdds: '', found: '', opportunityKey: '', note: '', checkedLocal: '',
});

const numbers = s => String(s).split(/[\s,;]+/).filter(Boolean).map(Number);

export default function SpotChecks() {
  const [form, setForm] = useState(blank());
  const [items, setItems] = useState([]);
  const [candidates, setCandidates] = useState(null);
  const [msg, setMsg] = useState(null);
  const set = k => e => setForm({ ...form, [k]: e.target.value });

  const load = () => api.spotChecks().then(r => setItems(r.items)).catch(e => setMsg(e.message));
  useEffect(() => { load(); }, []);

  const checkedMs = form.checkedLocal ? new Date(form.checkedLocal).getTime() : Date.now();
  const fp = fairPrice(Number(form.pinnacleOdds), numbers(form.pinnacleOtherOdds));
  const soft = Number(form.softOdds);
  const preview = fp && soft > 1
    ? soft > fp.fair ? 'valuebet' : soft > Number(form.pinnacleOdds) ? 'above_pinnacle_only' : 'none'
    : null;

  const search = async () => {
    try {
      const r = await api.opportunities({ state: 'all', q: form.event, around: checkedMs, windowMin: 10, limit: 50 });
      setCandidates(r.items);
    } catch (e) {
      setMsg(e.message);
    }
  };

  const submit = async e => {
    e.preventDefault();
    try {
      await api.addSpotCheck({ ...form, checkedMs: form.checkedLocal ? checkedMs : undefined });
      setForm({ ...blank(), mode: form.mode, sport: form.sport, softBookmaker: form.softBookmaker });
      setCandidates(null);
      setMsg('Saved.');
      load();
    } catch (err) {
      setMsg(err.message);
    }
  };

  const remove = async id => {
    if (!window.confirm('Delete this spot check?')) return;
    await api.deleteSpotCheck(id);
    load();
  };

  return (
    <>
      <section className="card">
        <h2>New spot check</h2>
        <p className="muted small">
          Open the same market on Pinnacle (or Sportmarket) and on Betano/Stoiximan at the same moment. Enter Pinnacle's price on the
          side you are checking and on the other side(s), then the Betano/Stoiximan price on the checked side. The tool works out
          Pinnacle's fair price and whether BetBurger should have shown a valuebet. Then look in Live opportunities, or use "Find in
          BetBurger data", and record whether it was there.
        </p>
        <form onSubmit={submit} className="grid">
          <label>Checked at (your local time; empty = now)<input type="datetime-local" step="1" value={form.checkedLocal} onChange={set('checkedLocal')} /></label>
          <label>Prematch or live
            <select value={form.mode} onChange={set('mode')}><option value="prematch">Prematch</option><option value="live">Live</option></select>
          </label>
          <label>Sport<input value={form.sport} onChange={set('sport')} placeholder="Soccer" /></label>
          <label>Event<input value={form.event} onChange={set('event')} placeholder="Team A - Team B" /></label>
          <label>Market and side<input value={form.market} onChange={set('market')} placeholder="Over 2.5 goals" /></label>
          <label>Pinnacle price, this side<input inputMode="decimal" value={form.pinnacleOdds} onChange={set('pinnacleOdds')} placeholder="1.95" /></label>
          <label>Pinnacle price, other side(s)<input value={form.pinnacleOtherOdds} onChange={set('pinnacleOtherOdds')} placeholder="1.95  (or two prices for 1X2)" /></label>
          <label>Bookmaker
            <select value={form.softBookmaker} onChange={set('softBookmaker')}>
              <option>Stoiximan</option><option>Betano</option><option>BetanoPE</option><option>BetanoPT</option><option>Other</option>
            </select>
          </label>
          <label>Bookmaker price, this side<input inputMode="decimal" value={form.softOdds} onChange={set('softOdds')} placeholder="2.05" /></label>
          <label>Did BetBurger show it?
            <select value={form.found} onChange={set('found')}>
              <option value="">choose…</option><option value="yes">Yes</option><option value="no">No</option><option value="unsure">Unsure</option>
            </select>
          </label>
          <label className="wide">Note<input value={form.note} onChange={set('note')} /></label>
          <div className="wide preview">
            {fp ? <>Pinnacle fair price {odds(fp.fair)} (margin {pct(fp.marginPct)}){preview && <> · <b>{EXPECTED[preview]}</b></>}</> : <span className="muted">Enter Pinnacle's prices to see the fair price.</span>}
          </div>
          <div className="wide row">
            <button type="button" onClick={search}>Find in BetBurger data</button>
            <button type="submit" className="primary">Save spot check</button>
            {msg && <span className="muted">{msg}</span>}
          </div>
        </form>
        {candidates && (
          <div className="scroll">
            <p className="small muted">{candidates.length} received within 10 minutes of the check time{form.event ? ` matching "${form.event}"` : ''}:</p>
            <table>
              <tbody>
                {candidates.map(o => (
                  <tr key={o.key}>
                    <td>{o.eventName}</td><td>{o.market}</td><td>{o.targetBookmaker} {odds(o.targetOdds)}</td>
                    <td>{o.referenceBookmaker} {odds(o.referenceOdds)}</td><td>{utc(o.firstSeenMs)} → {utc(o.lastSeenMs)}</td>
                    <td><button type="button" onClick={() => setForm({ ...form, found: 'yes', opportunityKey: o.key })}>This one</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Spot checks ({items.length})</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>Checked</th><th>Event</th><th>Market</th><th>Pinnacle</th><th>Fair</th><th>Bookmaker</th><th>Expected</th><th>Shown?</th><th></th></tr></thead>
            <tbody>
              {items.map(s => (
                <tr key={s.id}>
                  <td>{utc(s.checked_ms)}</td>
                  <td>{s.event}<div className="muted small">{s.sport} · {s.mode}</div></td>
                  <td>{s.market}</td>
                  <td>{odds(s.pinnacle_odds)} / {s.pinnacleOtherOdds.map(odds).join(' / ')}</td>
                  <td>{odds(s.fairOdds)}</td>
                  <td>{s.soft_bookmaker} {odds(s.soft_odds)}</td>
                  <td>{EXPECTED[s.expected]}</td>
                  <td className={s.expected === 'valuebet' && s.found === 'no' ? 'bad-text' : ''}>{s.found}</td>
                  <td><button onClick={() => remove(s.id)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
