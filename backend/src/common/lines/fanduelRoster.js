// Compare identities and sides, not prices, lines or just the row count.
// A named disabled selection accounts for its side even when the entire
// team is unavailable. Only a full scrape can confirm an unexplained loss.
const confirmMs = 30_000;
const maxGapMs = 10 * 60_000;
const id = r => (r.player_key ?? r.playerKey) + ":" + r.side;
const keys = list => new Set(list.map(id));
const sorted = set => [...set].sort().join("|");

export function checkRoster(existing, rows, unavailable, previous, at, quick) {
  const prior = [...existing.values()].filter(r => r.section === "main" && !r.gone_at);
  const expected = keys([...prior, ...(previous?.paused ?? [])]);
  const prices = rows.filter(r => r.section === "main");
  const locks = unavailable.filter(r => r.section === "main");
  const observed = keys([...prices,...locks]);
  const active = keys(prices);
  const paused = [...new Map(locks.map(r => [id(r),r])).values()];
  const conflict = paused.some(r => active.has(id(r))) ||
    [...Map.groupBy(prices,id).values()].some(group =>
      group.some(r => r.line !== group[0].line || r.odds !== group[0].odds));
  const missing = [...expected].filter(key => !observed.has(key));
  const details = { initial:expected.size, final:observed.size, held:missing.length };
  const state = { paused, verify:previous?.verify ?? null, seen:+at };
  const newlyLocked = new Set(prior.filter(r => !r.suspended_at && !active.has(id(r)) &&
    observed.has(id(r))).map(r => r.player_key));
  // During a team-wide suspension other players' prices can repaint in the
  // same frame. Keep tracking them, but recheck before a Telegram Value alert.
  if (newlyLocked.size >= 2) state.verify = +at;
  // Never confirm a structural conflict, a blank section or two events
  // produced by the same partial render.
  if (conflict || !observed.size || missing.length) {
    const signature = sorted(observed);
    const priorReview = previous?.review;
    const same = priorReview?.signature === signature && +at - priorReview.since <= maxGapMs;
    const review = same ? priorReview : { signature, since:+at };
    if (quick || conflict || !observed.size || !same || +at - review.since < confirmMs) {
      const waiting = quick ? (same ? priorReview : null) : conflict || !observed.size ? null : review;
      const retained = [...(previous?.paused ?? []),...paused];
      return { incomplete:details, state:{ ...state, review:waiting, holding:true,
        paused:[...new Map(retained.map(r => [id(r),r])).values()] } };
    }
  }

  if (!quick && state.verify != null && +at - state.verify >= confirmMs) state.verify = null;
  return { state };
}
