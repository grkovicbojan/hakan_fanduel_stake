import {pool} from '../../common/db/pool.js';
import {nbaDay,scoreboardMatch,readScore,firstJump} from '../../common/lines/gameClock.js';
import {teamsKey,playerKey,matchPlayerKeys} from '../../common/lines/normalize.js';
import {closeBet,transaction} from './store.js';

export function playerResult(summary,entry) {
  const groups=summary.boxscore?.players;
  if (!Array.isArray(groups) || groups.length!==2 ||
      teamsKey(...groups.map(t=>t.team?.displayName))!==entry.teams) return null;
  const players=groups.flatMap(team=>(team.statistics??[]).flatMap(group=>{
    const columns=group.labels??[];
    if (!['PTS','REB','AST'].every(col=>columns.includes(col))) return [];
    return (group.athletes??[]).map(a=>({id:a.athlete?.id,name:a.athlete?.displayName,
      dnp:a.didNotPlay,stats:Object.fromEntries(columns.map((k,i)=>[k,a.stats?.[i]]))}));
  })).filter(p=>p.id && p.name);
  const roster=new Map(players.map(p=>[playerKey(p.name),p.name]));
  const aliases=matchPlayerKeys(roster,new Map([[entry.playerKey,entry.player]]));
  const hits=players.filter(p=>playerKey(p.name)===(aliases.get(entry.playerKey)??entry.playerKey));
  if (hits.length!==1) return null;
  const {id,name,dnp,stats}=hits[0];
  if (dnp===true) return {id,name,status:'void',reason:'Did not play'};
  const values=['PTS','REB','AST'].map(k=>/^\d+$/.test(String(stats[k]))?Number(stats[k]):NaN);
  if (dnp!==false || !values.every(Number.isSafeInteger)) return null;
  const [points,rebounds,assists]=values;
  const totals={points,rebounds,assists,pra:points+rebounds+assists};
  const actual=totals[entry.market];
  if (!Number.isFinite(actual)) return null;
  const win=entry.side==='over'?actual>entry.line:actual<entry.line;
  return {id,name,...totals,actual,status:actual===entry.line?'void':win?'won':'lost',
    reason:actual===entry.line?'Push':'Final box score'};
}

export async function resolveGame(bets,match,summary) {
  const event=summary.header?.competitions?.[0];
  const status=event?.status?.type;
  if (String(summary.header?.id)!==match.id || !status) return 'Unverified event';
  const cancelled=status.name==='STATUS_CANCELED'||status.name==='STATUS_CANCELLED';
  const final=cancelled || (status.completed && status.state==='post' && /^STATUS_FINAL/.test(status.name));
  const jump=firstJump(summary,match);
  await transaction(async db=>{
    for(const bet of bets) {
      if (jump && (+jump!==+bet.closed_at || bet.closing?.basis!=='Jump ball')) {
        await closeBet(db,bet,jump,'Jump ball');
      }
      if (!final) continue;
      const grade=cancelled?{status:'void',reason:'Cancelled'}:playerResult(summary,bet.entry);
      if (!grade) {
        if (bet.result?.evidence) continue;
        await db.query("UPDATE paper_bets SET checked_at=now(),note='Unverified player or missing statistics' WHERE id=$1",[bet.id]);
        continue;
      }
      if(jump && bet.recorded_at>=jump) Object.assign(grade,{status:'void',reason:'Entry not before verified tip-off'});
      const result={...grade,provider:'ESPN',event:match.id};
      await db.query(`UPDATE paper_bets SET result=$2,status=$3,settled_at=coalesce(settled_at,now()),
        checked_at=now(),note=null WHERE id=$1`,[bet.id,result,grade.status]);
    }
  });
  return final?null:'Waiting for a final score';
}

// Process a bounded batch, rechecking settled games for box-score corrections.
// An outage, an absent name or an ambiguous fixture never becomes a loss.
export async function settleDue(fetchData=readScore) {
  const {rows}=await pool.query(`WITH due AS (
    SELECT fd_game FROM paper_bets WHERE closed_at<=now() AND
      ((status='pending' AND (checked_at IS NULL OR checked_at<now()-interval '10 minutes')) OR
       (settled_at>now()-interval '48 hours' AND checked_at<now()-interval '4 hours'
         AND (entry->>'origin' IS DISTINCT FROM 'history' OR closed_at>now()-interval '48 hours')))
    GROUP BY fd_game ORDER BY min(checked_at) NULLS FIRST LIMIT 8
  ) SELECT b.* FROM paper_bets b JOIN due USING(fd_game) WHERE closed_at IS NOT NULL`);
  const boards=new Map();
  for(const [game,bets] of Map.groupBy(rows,b=>b.fd_game)) {
    const b=bets[0],day=nbaDay(b.starts);
    let note='No unique matching fixture';
    try {
      if (!boards.has(day)) boards.set(day,fetchData('scoreboard?dates='+day));
      const board=await boards.get(day);
      const match=scoreboardMatch(board.events??[],{teams_key:b.entry.teams,start:b.starts});
      if(match) {
        const type=board.events.find(e=>String(e.id)===match.id)?.status?.type;
        note='Waiting for a final score';
        if (type?.completed || /^STATUS_CANCEL/.test(type?.name) || (type?.state==='in' && b.closing?.basis!=='Jump ball'))
          note=await resolveGame(bets,match,await fetchData('summary?event='+match.id));
      }
    } catch {
      note='Result check unavailable; will retry';
    }
    if(note) await pool.query('UPDATE paper_bets SET checked_at=now(),note=$2 WHERE fd_game=$1 AND closed_at IS NOT NULL',[game,note]);
  }
}
