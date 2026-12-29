import {pool} from '../../common/db/pool.js';
import {UserError} from '../../common/http.js';
import {marketNames,sources,directions,ranges} from '../../../../shared/research.mjs';
import {study} from './store.js';

const numbers=`count(*)::int bets,count(distinct fd_game)::int games,
  count(*) filter(where status='won')::int wins,count(*) filter(where status='lost')::int losses,
  count(*) filter(where status='void')::int voids,count(*) filter(where status='pending')::int pending,
  avg(odds)::float8 odds,avg(val)::float8 value, avg(clv)::float8 clv,count(clv)::int priced,
  count(*) filter(where closed_at IS NOT NULL AND clv IS NULL)::int missing,
  count(*) filter(where status IN ('won','lost'))::int risked,
  count(*) filter(where status<>'pending')::int stakes,
  coalesce(sum(payout),0)::float8 payout,coalesce(sum(profit),0)::float8 profit`;

export function totals(r={}) {
  const row={bets:0,games:0,wins:0,losses:0,voids:0,pending:0,priced:0,missing:0,risked:0,stakes:0,profit:0,payout:0,...r};
  return {...row,winRate:row.risked?100*row.wins/row.risked:null,roi:row.stakes?100*row.profit/row.stakes:null};
}

export async function report(q) {
  const config=await study();
  const values=[config.settings.valueCuts,config.settings.oddsCuts],filters=['true'];
  const add=(expr,v)=>{values.push(v);filters.push(expr+' $'+values.length);};
  for(const [field,options] of Object.entries({market:marketNames,side:directions,source:sources})) {
    if(q[field]) {
      if(!Object.hasOwn(options,q[field])) throw new UserError('Unknown filter.');
      add("entry->>'"+field+"' =",q[field]);
    }
  }
  if(q.status) add('status =',q.status);
  if(q.mode) {
    if (!['manual','auto','history','live'].includes(q.mode)) throw new UserError('Unknown recording mode.');
    filters.push(q.mode==='history'?"entry->>'origin'='history'":"entry->>'origin' IS DISTINCT FROM 'history'");
    if (q.mode==='manual' || q.mode==='auto') add('manual =',q.mode==='manual');
  }
  if(q.clv==='available') filters.push("closing->'posted'->>'value' IS NOT NULL");
  if(q.clv==='missing') filters.push("closed_at IS NOT NULL AND closing->'posted'->>'value' IS NULL");
  if(q.search) {
    values.push(String(q.search).slice(0,120));
    filters.push(`strpos(lower((entry->>'player')||' '||(entry->>'game')),lower($${values.length}))>0`);
  }
  for(const field of ['from','to']) if(q[field]) {
    const date=Date.parse(q[field]+'T00:00:00Z');
    if(!Number.isFinite(date)) throw new UserError('Invalid date.');
    add(field==='from'?'recorded_at >=':'recorded_at <',new Date(date+(field==='to'?86400000:0)));
  }
  const base=`WITH sample AS (SELECT *, (entry->>'tpOdds')::float8 AS odds,
    (entry->>'value')::float8 AS val,(closing->'posted'->>'value')::float8 AS clv
    FROM paper_bets WHERE ${filters.join(' AND ')}), priced AS (
    SELECT *,CASE WHEN entry->>'origin'='history' THEN closed_at ELSE settled_at END AS chart_at,
    width_bucket(round(val::numeric,10)::float8,$1::float8[]) AS vb,width_bucket(odds,$2::float8[]) AS ob,
    CASE status WHEN 'won' THEN odds WHEN 'void' THEN 1 WHEN 'lost' THEN 0 END AS payout,
    CASE status WHEN 'won' THEN odds-1 WHEN 'void' THEN 0 WHEN 'lost' THEN -1 END AS profit FROM sample
    ), filtered AS (SELECT * FROM priced WHERE true`;
  let where='';
  for(const [name,col] of [['band','vb'],['odds','ob']]) if(q[name]!=null && q[name]!==''){
    if(!/^\d{1,5}$/.test(q[name])) throw new UserError('Invalid range.');
    values.push(Number(q[name]));where+=' AND '+col+'=$'+values.length;
  }
  const sql=base+where+') ';
  const page=Number.isSafeInteger(+q.page)&&+q.page>=0&&+q.page<=5000?+q.page:0;
  const db=await pool.connect();
  try{
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows:stats}=await db.query(sql+`SELECT vb,ob,${numbers} FROM filtered GROUP BY GROUPING SETS((),(vb),(ob))`,values);
    const {rows:dates}=await db.query(sql+`SELECT (chart_at at time zone 'UTC')::date::text AS day,
      sum(sum(profit)) OVER(ORDER BY (chart_at at time zone 'UTC')::date::text)::float8 profit
      FROM filtered WHERE settled_at IS NOT NULL GROUP BY 1 ORDER BY 1`,values);
    const {rows:bets}=await db.query(sql+`SELECT id,entry,recorded_at,manual,status,current_quote,low,high,starts,
      closed_at,closing,settled_at,result,note,profit FROM filtered ORDER BY recorded_at DESC,id DESC
      LIMIT 30 OFFSET ${page*30}`,values);
    const groups=(key,cuts)=>ranges(cuts,key==='vb'?'%':'').map((label,i)=>({label,...totals(stats.find(r=>r[key]===i))}));
    const {rows:archive}=await db.query(`SELECT game,cutoff,settings->>'margin' AS margin,settings->>'minimum' AS minimum,
      jsonb_agg(d.item ORDER BY d.item->>'player') AS roster,
      count(*)::int AS players,count(*) FILTER(WHERE item->>'reason'='recorded')::int AS recorded,
      count(*) FILTER(WHERE item->>'reason'='unmatched')::int AS unmatched,
      count(*) FILTER(WHERE item->>'reason'='noPrice')::int AS missing,
      count(*) FILTER(WHERE item->>'reason'='below')::int AS below,
      count(*) FILTER(WHERE item->>'reason'='unstable')::int AS unstable
      FROM paper_replays CROSS JOIN LATERAL jsonb_each(decisions) AS d(player,item)
      GROUP BY tp_game ORDER BY cutoff DESC,tp_game`);
    return {...config,archive,overall:totals(stats.find(r=>r.vb===null && r.ob===null)),byValue:groups('vb',values[0]),
      byOdds:groups('ob',values[1]),dates,bets,page};
  }finally{await db.query('ROLLBACK');db.release();}
}
