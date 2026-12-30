import {pool} from '../../common/db/pool.js';
import {valuePercent} from '../../../../shared/marketRules.mjs';
import {defaultsForStudy} from '../../../../shared/research.mjs';
import {evaluate,fixedQuote,closing,priceAt} from './pricing.js';
import {UserError} from '../../common/http.js';

export const limit=100000;
export const schema=`
CREATE TABLE IF NOT EXISTS paper_study (
  id boolean PRIMARY KEY CHECK(id), settings jsonb NOT NULL, total integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS paper_replays (
  tp_game text PRIMARY KEY, fd_game text NOT NULL UNIQUE, event_id text NOT NULL UNIQUE,
  game text NOT NULL, cutoff timestamptz NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
  settings jsonb NOT NULL, decisions jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_bets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fd_game text NOT NULL, player_key text NOT NULL, entry jsonb NOT NULL,
  recorded_at timestamptz NOT NULL, starts timestamptz NOT NULL,
  manual boolean NOT NULL, status text NOT NULL DEFAULT 'pending',
  current_quote jsonb NOT NULL, low float8 NOT NULL, high float8 NOT NULL,
  closed_at timestamptz, closing jsonb, settled_at timestamptz, result jsonb,
  checked_at timestamptz, note text, UNIQUE(fd_game,player_key)
);
CREATE INDEX IF NOT EXISTS paper_by_date ON paper_bets(recorded_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS paper_open ON paper_bets(starts) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS paper_waiting ON paper_bets(checked_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS paper_ticks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, bet_id bigint NOT NULL REFERENCES paper_bets,
  at timestamptz NOT NULL, quote jsonb NOT NULL, confirmed_at timestamptz
);
CREATE INDEX IF NOT EXISTS paper_tick_time ON paper_ticks(bet_id,at,id);
`;
export async function initStudy() {
  await pool.query(schema);
  await pool.query('INSERT INTO paper_study(id,settings) VALUES(true,$1) ON CONFLICT DO NOTHING',[defaultsForStudy]);
}

export async function study(db=pool,lock=false) {
  const {rows:[s]}=await db.query('SELECT settings,total FROM paper_study WHERE id'+(lock?' FOR UPDATE':''));
  return {...s,limit};
}

export async function transaction(fn) {
  const db=await pool.connect();
  try {
    await db.query('BEGIN');
    const result=await fn(db);
    await db.query('COMMIT');
    return result;
  } catch(e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {db.release();}
}

// Match prices only within their own market's last complete observation.
// Supplemental tabs must never renew or retire a Player Points price.
export async function bookNow(db,settings) {
  const {rows}=await db.query(`WITH fresh AS (
    SELECT o.book,o.game_id,o.market,o.player_name,o.player_key,o.side,o.source,o.line,o.odds,o.last_seen_at,
      g.game_name,g.teams_key,coalesce(g.start_time,s.scheduled,p.starts) AS start,
      max(o.last_seen_at) OVER(PARTITION BY o.book,o.game_id,o.market) AS latest
    FROM line_games g LEFT JOIN line_scans s USING(book,game_id)
    LEFT JOIN p2_games p ON g.book='fanduel' AND p.game_id=g.game_id
    CROSS JOIN LATERAL (
      SELECT * FROM line_odds prices WHERE prices.book=g.book AND prices.game_id=g.game_id
        AND prices.market IN ('points','rebounds','assists','pra')
        AND prices.source IN ('main','alt','milestone') AND prices.odds>1 AND prices.gone_at IS NULL AND prices.suspended_at IS NULL
        AND prices.last_seen_at>now()-interval '10 minutes' AND prices.last_seen_at<=clock_timestamp()
        AND (prices.market<>'points' OR prices.last_seen_at>=coalesce(g.main_seen_at,g.last_seen_at))
      OFFSET 0
    ) o
    WHERE g.book IN ('fanduel','tipico') AND s.live_at IS NULL AND p.live_at IS NULL
      AND (coalesce(g.start_time,s.scheduled,p.starts)>now() OR s.pre_until>now()))
    SELECT * FROM fresh WHERE last_seen_at=latest AND start IS NOT NULL`);
  return evaluate(rows,settings);
}

// Both manual and automatic writers lock the study row. One player gets
// one immutable entry per game, across markets, directions and restarts.
async function insert(db,state,row,manual,now) {
  if(state.total>=limit || +new Date(row.start)<=+now) return null;
  const quote={source:row.source,fair:row.fair,raw:row.raw,value:row.value,observed:row.observed,
    fdMain:row.fdMain,tpMain:row.line,tpCurrent:row.tpOdds};
  const {rows:[saved]}=await db.query(`INSERT INTO paper_bets
    (fd_game,player_key,entry,recorded_at,starts,manual,current_quote,low,high)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [row.fdGame,row.playerKey,row,now,row.start,manual,quote,row.value]);
  if(!saved) return null;
  await db.query('INSERT INTO paper_ticks(bet_id,at,quote) VALUES($1,$2,$3)',[saved.id,now,quote]);
  await db.query('UPDATE paper_study SET total=total+1 WHERE id');
  state.total++;
  return saved.id;
}

export async function track(request) {
  return transaction(async db=>{
    const state=await study(db,true);
    if(state.total>=limit) throw new UserError('Study capacity reached.');
    const book=await bookNow(db,state.settings);
    const row=book.candidates.find(r=>r.id===request?.id);
    if (!row || row.tpOdds!==request.tpOdds || row.fair!==request.fair || row.source!==request.source)
      throw new UserError('This quote changed or expired. Refresh and review the new price.');
    const id=await insert(db,state,row,true,new Date());
    if (!id) throw new UserError('Already tracked for this game, or the game has started.');
    return {id};
  });
}

export async function closeBet(db,bet,cutoff,basis) {
  const {rows:ticks}=await db.query(`SELECT at, CASE WHEN confirmed_at<$2 THEN jsonb_set(quote,'{observed}',to_jsonb(confirmed_at))
      ELSE quote END AS quote FROM paper_ticks WHERE bet_id=$1 AND at<$2 ORDER BY at,id`,[bet.id,cutoff]);
  const close={...closing(ticks,cutoff,bet.entry),basis};
  const values=ticks.map(t=>t.quote.value).filter(Number.isFinite);
  const bounds=values.reduce(([lo,hi],x)=>[Math.min(lo,x),Math.max(hi,x)],[bet.entry.value,bet.entry.value]);
  await db.query(`UPDATE paper_bets SET closed_at=$2,closing=$3,current_quote=$4,low=$5,high=$6 WHERE id=$1`,
    [bet.id,cutoff,close,ticks.at(-1)?.quote??{},...bounds]);
  return close;
}

function signature(q) {
  return JSON.stringify([q.source,q.raw,q.fair,q.fdMain,q.tpMain,q.tpCurrent]);
}

async function observeQuote(db,bet,quote,at) {
  const previous=bet.current_quote;
  const changed=signature(quote)!==signature(previous);
  if (!changed && +new Date(quote.observed)===+new Date(previous.observed)) return;
  if (changed) {
    await db.query('INSERT INTO paper_ticks(bet_id,at,quote) VALUES($1,$2,$3)',[bet.id,at,quote]);
  } else {
    await db.query(`UPDATE paper_ticks SET confirmed_at=$2 WHERE id=(
      SELECT id FROM paper_ticks WHERE bet_id=$1 ORDER BY at DESC,id DESC LIMIT 1)`,[bet.id,quote.observed]);
  }
  await db.query(`UPDATE paper_bets SET current_quote=$2,low=least(low,$3),high=greatest(high,$3)
    WHERE id=$1`,[bet.id,quote,quote.value]);
  bet.current_quote=quote;
}

async function replayPage(db,bet,page) {
  const r=bet.entry, fd=page.book==='fanduel';
  if (page.gameId!==(fd?r.fdGame:r.tpGame) || page.at<=bet.recorded_at) return;
  const rows=page.rows.filter(o=>o.market===r.market);
  if(!rows.some(o=>o.source==='main')) return;
  const player=rows.filter(o=>o.playerKey===(fd?r.playerKey:r.tpKey));
  const main=player.filter(o=>o.source==='main');
  if(new Set(main.map(o=>o.line)).size>1) return;
  const quote={...bet.current_quote};
  if (fd) {
    const price=priceAt(player.map(o=>({...o,last_seen_at:page.at})),r.line,r.side,r.margin);
    Object.assign(quote,{fdMain:main[0]?.line??null,source:price?.source??null,
      raw:price?.raw??null,fair:price?.fair??null,observed:price?.observed??null,
      value:valuePercent(r.tpOdds,price?.fair)});
  } else {
    quote.tpMain=main[0]?.line??null;
    quote.tpCurrent=main.find(o=>o.side===r.side)?.odds??null;
  }
  await observeQuote(db,bet,quote,page.at);
}

export async function scanStudy(since=new Map(),pages=[]) {
  return transaction(async db=>{
    const state=await study(db,true);
    const book=await bookNow(db,state.settings);
    const {rows:open}=await db.query(`SELECT b.*,least(p.live_at,s.live_at) AS live,
      coalesce(g.start_time,s.scheduled,p.starts,b.starts) AS scheduled,s.pre_until,s.clock_status
      FROM paper_bets b LEFT JOIN line_games g ON g.book='fanduel' AND b.fd_game=g.game_id
      LEFT JOIN line_scans s ON s.book='fanduel' AND b.fd_game=s.game_id
      LEFT JOIN p2_games p ON b.fd_game=p.game_id
      WHERE b.closed_at IS NULL FOR UPDATE OF b`);
    const now=new Date(),seen=new Set();
    for (const bet of open) {
      seen.add(bet.fd_game+':'+bet.player_key);
      const stop=bet.live??bet.scheduled;
      for(const page of pages) if(page.at<stop || (!bet.live && bet.pre_until>page.at))
        await replayPage(db,bet,page);
      if (bet.live || (stop<=now && !(bet.pre_until>now))) {
        await closeBet(db,bet,stop,bet.live?(bet.clock_status==='tipoff'?'Jump ball':'Live detected'):'Scheduled');
        continue;
      }
      await observeQuote(db,bet,fixedQuote(bet.entry,book),now);
    }
    const pending=new Map();
    if (state.settings.enabled && state.total<limit) {
      // Suppress intermediate repaints just like Telegram, without relying
      // on notification subscriptions or their per-destination settings.
      for (const r of book.candidates) {
        const key=r.fdGame+':'+r.playerKey;
        if (!r.qualifies || seen.has(key) || +r.start<=+now) continue;
        seen.add(key);
        const stamp=JSON.stringify([r.id,r.tpOdds,r.source,r.fair,r.margin,r.minimum]);
        const first=since.get(stamp)??+now;
        if (+now-first<1000) pending.set(stamp,first);
        else await insert(db,state,r,false,now);
      }
    }
    return pending;
  });
}
