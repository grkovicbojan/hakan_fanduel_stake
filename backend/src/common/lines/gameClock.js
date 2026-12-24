// Auxiliary public scoreboard: no credentials, customer data or bets. The
// collector's live marker is final, even if this source subsequently lags.
import { teamsKey } from "./normalize.js";
import { pool } from "../db/pool.js";
import { logger } from "../lib/logger.js";

const base = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/";
const zone = new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"});
export const nbaDay = date => zone.format(date).replaceAll("-","");
const minute = 60000;

export function scoreboardMatch(events, fixture) {
  const valid = [];
  for (const event of events) {
    const game=event.competitions?.[0], sides=game?.competitors;
    if (!Array.isArray(sides) || sides.length!==2 || !/^\d+$/.test(event.id)) continue;
    const names=sides.map(s=>s.team?.displayName);
    const start=Date.parse(event.date);
    if (!names.every(Boolean) || teamsKey(...names)!==fixture.teams_key ||
        !Number.isFinite(start) || Math.abs(start-Number(fixture.start))>60*minute) continue;
    const status=event.status ?? game.status;
    const type=status?.type;
    if (!type || !["pre","in","post"].includes(type.state)) continue;
    const closed = type.state!=="pre" || type.completed || Number(status.period)>0 ||
      /cancel|postpon|suspend|abandon/i.test(type.name);
    if (!closed && !["STATUS_SCHEDULED","STATUS_DELAYED","STATUS_PREGAME"].includes(type.name)) continue;
    valid.push({id:String(event.id),state:closed?"closed":"pre",start});
  }
  return valid.length===1 ? valid[0] : null;
}

export function firstJump(data, match, now=Date.now()) {
  if (String(data.header?.id)!==match.id || !Array.isArray(data.plays)) return null;
  const entry=data.plays.find(p=>p.period?.number===1 && p.clock?.displayValue==="12:00" && /jump\s*ball/i.test(p.type?.text));
  const t=Date.parse(entry?.wallclock);
  return Number.isFinite(t) && t<=now && Math.abs(t-match.start)<120*minute ? new Date(t) : null;
}

export async function readScore(path,send=fetch) {
  const res=await send(base+path,{redirect:"error",signal:AbortSignal.timeout(6500)});
  if (!res.ok) throw new Error("Scoreboard HTTP "+res.status);
  const date=Date.parse(res.headers.get("date"));
  if (Number(res.headers.get("age"))>45 || (Number.isFinite(date) && Date.now()-date>45000)) throw new Error("Stale scoreboard");
  return res.json();
}

export async function applyStatus(fixtures, status, at, monitor) {
  // Never extend a price's freshness. This lease concerns the game clock only.
  const live=status.state==="closed";
  const keys=fixtures.map(f=>({book:f.book,id:f.game_id}));
  await pool.query(`INSERT INTO line_scans(book,game_id,attempted_at,state,live_at,pre_until,clock_at,clock_status)
    SELECT book,id,$2,'waiting',CASE WHEN $3 THEN $2::timestamptz END,
      CASE WHEN NOT $3 THEN $2::timestamptz+interval '45 seconds' END,$2,$4
    FROM jsonb_to_recordset($1) AS f(book text,id text)
    ON CONFLICT(book,game_id) DO UPDATE SET
      live_at=least(line_scans.live_at,excluded.live_at),
      pre_until=greatest(line_scans.pre_until,excluded.pre_until),
      clock_at=excluded.clock_at,clock_status=$4,
      state=CASE WHEN $3 THEN 'live' ELSE line_scans.state END
    WHERE line_scans.live_at IS NULL OR $3`,[JSON.stringify(keys),at,live,status.state]);
  if (live) {
    for (const f of fixtures) if (f.book==="fanduel") await monitor.live({gameId:f.game_id,at});
  }
}

export async function checkScores(monitor,send=fetch) {
  if (!monitor.ready) return;
  const {rows}=await pool.query(`SELECT g.book,g.game_id,g.teams_key,coalesce(g.start_time,s.scheduled,p.starts) AS start
    FROM line_games g LEFT JOIN line_scans s USING(book,game_id)
    LEFT JOIN p2_games p ON g.book='fanduel' AND g.game_id=p.game_id
    WHERE g.book IN ('fanduel','tipico') AND s.live_at IS NULL AND p.live_at IS NULL
      AND coalesce(g.start_time,s.scheduled,p.starts) BETWEEN now()-interval '90 minutes' AND now()+interval '15 minutes'`);
  const days=Map.groupBy(rows,f=>nbaDay(f.start));
  for (const [day,fixtures] of days) {
    const data=await readScore("scoreboard?dates="+day,send);
    if (!Array.isArray(data.events)) throw Error("Invalid scoreboard");
    const pairs=fixtures.map(f=>({f,match:scoreboardMatch(data.events,f)})).filter(x=>x.match);
    const ended=[];
    for (const [,list] of Map.groupBy(pairs,x=>x.match.id)) {
      if (new Set(list.map(x=>x.f.book)).size!==list.length) continue;
      const status=list[0].match, games=list.map(x=>x.f);
      await applyStatus(games,status,new Date(),monitor);
      if (status.state==="closed") ended.push({games,status});
    }
    for (const {games,status} of ended) {
      const at=firstJump(await readScore("summary?event="+status.id,send),status);
      if (!at) continue;
      // A first-play stamp can tighten a late detection, never undo an
      // earlier live signal. Do not manufacture observations for any gap.
      for (const g of games) {
        await pool.query(`UPDATE line_scans SET live_at=least(live_at,$3),clock_status='tipoff'
          WHERE book=$1 AND game_id=$2`,[g.book,g.game_id,at]);
        if (g.book==="fanduel") await pool.query("UPDATE p2_games SET live_at=least(live_at,$2) WHERE game_id=$1",[g.game_id,at]);
      }
      monitor.changes.emit("change");
    }
  }
}

export function startGameClock(monitor) {
  let pending, stopped=false, retryAt=0;
  const tick=()=>{
    if (pending || stopped || Date.now()<retryAt || !monitor.ready) return;
    pending=checkScores(monitor).catch(error=>{
      logger.warn("Scoreboard unavailable; using bookmaker markers and schedule",{error:error.message});
      retryAt=Date.now()+(error.message.includes("429")?300000:60000);
    }).finally(()=>{pending=null;});
  };
  const timer=setInterval(tick,15000);
  timer.unref();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}
