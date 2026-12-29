// Offline, one-way import into the existing study. A bare invocation is a
// read-only preview. No collector tables, odds or prior entries are edited.
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {pool} from '../../common/db/pool.js';
import {firstJump,nbaDay,readScore,scoreboardMatch} from '../../common/lines/gameClock.js';
import {playerKey} from '../../common/lines/normalize.js';
import {study,transaction} from './store.js';
import {playerResult} from './settle.js';
import {pairFixtures,replayGame} from './replay.js';

const fixtures=`SELECT g.book,g.game_id,g.teams_key,g.game_name,coalesce(g.start_time,s.scheduled,p.starts) as start,
 least(p.live_at,s.live_at) AS live,s.clock_status,
 min(o.first_seen_at) as first,max(o.last_seen_at) as last,
 jsonb_object_agg(o.player_key,o.player_name ORDER BY o.last_seen_at) AS players
 FROM line_games g JOIN line_odds o USING(book,game_id)
 LEFT JOIN line_scans s USING(book,game_id)
 LEFT JOIN p2_games p ON g.book='fanduel' AND g.game_id=p.game_id
 WHERE o.market='points' AND o.source='main' AND o.odds>1 AND g.book IN ('fanduel','tipico')
 GROUP BY g.book,g.game_id,g.game_name,g.teams_key,s.scheduled,p.starts,s.live_at,p.live_at,s.clock_status`;

// Last-seen evidence is replayed at its own timestamp, never joined onto
// earlier odds. A confirmation cannot create or reopen a historical price.
export async function readEvents(db,tp,fd,cutoff) {
  const {rows}=await db.query(`
    SELECT book,game_id,player_key,market,side,line,source,odds,event,at,id
    FROM line_odds_history
    WHERE ((book='tipico' AND game_id=$1 AND source='main')
        OR (book='fanduel' AND game_id=$2 AND source IN ('main','alt','milestone')))
      AND market='points' AND at<$3
    UNION ALL
    SELECT book,game_id,player_key,market,side,line,source,odds,'confirm',last_seen_at,0
    FROM line_odds
    WHERE ((book='tipico' AND game_id=$1 AND source='main')
        OR (book='fanduel' AND game_id=$2 AND source IN ('main','alt','milestone')))
      AND market='points' AND last_seen_at<$3 AND last_seen_at>changed_at
    ORDER BY at,id`,[tp.game_id,fd.game_id,cutoff]);
  return rows;
}

export async function saveReplay({tp,fd,settings,cutoff,eventId,bets,reasons}) {
  return transaction(async db=>{
    const state=await study(db,true);
    if(!isDeepStrictEqual(state.settings,settings)) throw Error('Study settings changed during replay.');
    const decisions=Object.fromEntries([...reasons].map(([key,reason])=>[key,{player:tp.players?.[key]??key,reason}]));
    const saved=await db.query(`INSERT INTO paper_replays(tp_game,fd_game,event_id,game,cutoff,settings,decisions)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING tp_game`,
      [tp.game_id,fd.game_id,eventId,tp.game_name,cutoff,settings,decisions]);
    if(!saved.rowCount) return 0;
    if(state.total+bets.length>state.limit) throw Error('Insufficient space for this game in the study.');
    let added=0;
    for(const {entry,at,ticks,closing,result} of bets) {
      if(at>=cutoff || ticks.some(t=>t.at<at || t.at>=cutoff)) throw Error('Invalid observation time.');
      const values=ticks.map(t=>t.quote.value).filter(Number.isFinite);
      const {rows:[bet]}=await db.query(`INSERT INTO paper_bets
          (fd_game,player_key,entry,recorded_at,starts,manual,status,current_quote,low,high,
           closed_at,closing,settled_at,result,checked_at,note)
        VALUES($1,$2,$3,$4,$5,false,$6,$7,$8,$9,$10,$11,
          CASE WHEN $6='pending' THEN NULL ELSE now() END,$12,now(),$13)
        ON CONFLICT(fd_game,player_key) DO NOTHING RETURNING id`,
      [fd.game_id,entry.playerKey,entry,at,tp.start,result?.status??'pending',ticks.at(-1).quote,
        Math.min(...values),Math.max(...values),cutoff,closing,result,
        result?null:'Unverified player or missing statistics']);
      if(!bet) throw Error('Player already in the study. No changes committed for this game.');
      await db.query(`INSERT INTO paper_ticks(bet_id,at,quote,confirmed_at)
        SELECT $1,at,quote,confirmed FROM jsonb_to_recordset($2) AS r(at timestamptz,quote jsonb,confirmed timestamptz)
        ORDER BY at`,[bet.id,JSON.stringify(ticks)]);
      added++;
    }
    await db.query('UPDATE paper_study SET total=total+$1 WHERE id',[added]);
    return added;
  });
}

async function remoteScore(path) {
  await wait(850);
  return readScore(path);
}

// A player omitted from the box score is not a zero. A human-reviewed
// inactive listing can resolve just that game/player, never a played row.
export function reviewedInactive(list,match,summary,entry) {
  const found=list.filter(r=>r.event===match.id && r.name===entry.player && playerKey(r.name)===entry.playerKey);
  if(found.length!==1 || !/^https:\/\/statsdmz\.nba\.com\/pdfs\/\d{8}\/\d{8}_[A-Z]{6}(?:_book)?\.pdf#page=1$/.test(found[0].evidence)) return null;
  if (summary.boxscore?.players?.length!==2 || summary.boxscore.players.some(team=>
    team.statistics?.some(s=>s.athletes?.some(a=>playerKey(a.athlete?.displayName)===entry.playerKey)))) return null;
  return {name:entry.player,status:'void',reason:'Inactive (reviewed)',evidence:found[0].evidence};
}

export async function archive({apply=false,score=remoteScore,inspect,inactive=[]}={}) {
  const state=await study();
  const {rows:[{boundary}]}=await pool.query(`SELECT min(recorded_at) AS boundary
    FROM paper_bets WHERE entry->>'origin' IS DISTINCT FROM 'history'`);
  if(!boundary) throw Error('No live study start found.');
  const games=(await pool.query(fixtures)).rows;
  const targets=games.filter(g=>g.book==='tipico' && g.start && g.start<boundary).sort((a,b)=>a.start-b.start);
  const references=games.filter(g=>g.book==='fanduel');
  const existing=new Set((await pool.query("SELECT DISTINCT fd_game FROM paper_bets")).rows.map(b=>b.fd_game));
  const {rows:[{ready}]}=await pool.query("SELECT to_regclass('paper_replays') IS NOT NULL AS ready");
  const imported=ready?new Set((await pool.query('SELECT tp_game FROM paper_replays')).rows.map(r=>r.tp_game)):new Set();
  const boards=new Map();
  const counts={games:0,players:0,existing:0,added:0,ticks:0,priced:0};
  const skipped=[];
  for(const {tp,fd} of pairFixtures(targets,references)) {
    if(imported.has(tp.game_id)){counts.existing++;continue;}
    if(!fd || existing.has(fd.game_id)){skipped.push([tp.game_id,fd?'Already tracked':'No unique fixture']);continue;}
    const date=nbaDay(tp.start);
    if(!boards.has(date)) boards.set(date,await score('scoreboard?dates='+date));
    const match=scoreboardMatch(boards.get(date).events??[],tp);
    if(!match){skipped.push([tp.game_id,'Unverified schedule']);continue;}
    const summary=await score('summary?event='+match.id);
    const type=summary.header?.competitions?.[0]?.status?.type;
    const cutoff=firstJump(summary,match);
    if(!cutoff || cutoff>=boundary || !type?.completed || type.state!=='post' || !/^STATUS_FINAL/.test(type.name)) {
      skipped.push([tp.game_id,'No verified pre-study tip-off or final result']);continue;
    }
    const stop=new Date(Math.min(+cutoff,...[tp.live,fd.live].filter(Boolean).map(Number)));
    const events=await readEvents(pool,tp,fd,stop);
    // Only the cutoff and pre-game data reach the selection engine. Results
    // are looked up after the entry, subsequent prices and close are frozen.
    const {bets,reasons}=replayGame({tp,fd,cutoff:stop,tipoff:cutoff,events,settings:state.settings});
    for(const bet of bets) {
      bet.entry.replayStop=stop;
      const grade=playerResult(summary,bet.entry)??reviewedInactive(inactive,match,summary,bet.entry);
      bet.result=grade?{...grade,provider:grade.evidence?'NBA final game report':'ESPN',event:match.id}:null;
      for(const key of [grade?.status??'pending',bet.entry.source]) counts[key]=(counts[key]??0)+1;
      counts.ticks+=bet.ticks.length;
      if(bet.closing.posted) counts.priced++;
    }
    const data={tp,fd,settings:state.settings,cutoff,eventId:match.id,bets,reasons};
    inspect?.(data);
    counts.games++;counts.players+=reasons.size;
    for(const reason of reasons.values()) counts[reason]=(counts[reason]??0)+1;
    if(apply) counts.added+=await saveReplay(data);
  }
  return {apply,boundary,counts,skipped};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const inactive=process.env.REVIEWED_INACTIVE ? JSON.parse(await readFile(process.env.REVIEWED_INACTIVE,'utf8')) : [];
    const result=await archive({apply:process.argv.slice(2).join(' ')==='--apply',inactive});
    console.log(JSON.stringify(result));
    if(result.skipped.length)process.exitCode=1;
  } finally {await pool.end();}
}
