import {germanTime} from './telegramTime.js';
import {phase2Events} from '../../../../shared/notificationRules.mjs';
import {directions} from '../../../../shared/research.mjs';

export const marketTitles={points:'Points',assists:'Assists',rebounds:'Rebounds',pra:'PRA'};
const tabs={points:'player-points',rebounds:'player-rebounds',assists:'player-assists',pra:'player-combos'};
const format=(n,digits=2)=>Number.isFinite(n)?n.toFixed(digits):'—';
const percent=v=>(v>0?'+':'')+format(v)+'%';
const pair=(over,under)=>format(over)+' / '+format(under);
export const escapeHtml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function eventButtons(row) {
  const buttons=[];
  const market=row.market??'points';
  for (const [name,raw,style] of [['FanDuel',row.fdUrl,'primary'],['Tipico',row.tpUrl,'danger']]) {
    if (!raw) continue;
    try {
      const url=new URL(raw);
      if (url.protocol!=='https:' || url.username || url.password) continue;
      if (name==='FanDuel') {
        if (url.hostname!=='sportsbook.fanduel.com' || !row.fdGame || !url.pathname.endsWith('-'+row.fdGame)) continue;
        url.searchParams.set('tab',tabs[market]??tabs.points);
      } else if (!/(^|\.)tipico\.(de|at|com)$/.test(url.hostname) || !row.tpGame ||
          url.pathname.match(/\/event\/(\d+)\/?$/)?.[1]!==String(row.tpGame)) continue;
      buttons.push({text:(name==='FanDuel'?'🔵 ':'🔴 ')+name+' ↗',url:url.href,style});
    } catch { /* Never substitute a different fixture or a generic home page. */ }
  }
  if(row.fdGame && row.playerKey && Object.hasOwn(marketTitles,market)) {
    // A locator, not an access grant. No credentials, bot data or signed bypass.
    const url=new URL('https://sport.weienwong.online/tipico-phase-2');
    url.search=new URLSearchParams({view:'history',game:row.fdGame,playerKey:row.playerKey,market,
      side:Object.hasOwn(directions,row.side)?row.side:'both'});
    buttons.push({text:'📈 Full History',url:url.href});
  }
  return buttons.length?{inline_keyboard:[buttons]}:null;
}

function snapshot(row,side) {
  const input=row.inputs?.main;
  if(row.fdMain) return row.fdMain;
  if(row.kind==='alt'||row.model) return {line:row.reference??input?.[0],odds:input?.[side==='over'?1:2]};
  return {line:row.fdLine,odds:row.fdOdds??row[side],over:row.over,under:row.under};
}

// Filter before taking the tail. A change only on the other side must not
// displace a relevant observation. Compute arrows before skipping rows.
export function compactHistory(timeline,row,at) {
  const side=row.side, both=!directions[side];
  const main=snapshot(row,side);
  const items=[];
  const append=(line,odds,changedAt,openingKnown=false)=>{
    if (!Number.isFinite(line) || !changedAt || !Number.isFinite(+new Date(changedAt))) return;
    const prior=items.at(-1);
    if (prior && prior.line===line && prior.odds===odds) return;
    items.push({line,odds,changedAt,openingKnown,delta:prior?Math.sign(line-prior.line):0});
  };
  for(const m of timeline) {
    if(+new Date(m.changedAt)>+new Date(at)) continue;
    append(m.fdLine,both?pair(m.over,m.under):m[side]??null,m.changedAt,m.openingKnown);
  }
  const hasHistory=items.length>0;
  const hasMain=Number.isFinite(main.line);
  if (hasMain) {
    const odds=both?pair(main.over,main.under):main.odds??null;
    const time=main.at && +new Date(main.at)>+new Date(items.at(-1)?.changedAt??0) &&
      +new Date(main.at)<=+new Date(at)?main.at:at;
    append(main.line,odds,time,row.openingKnown);
  }
  const visible=items.length<=4?items:[items[0],...items.slice(-3)];
  const alert=germanTime(at);
  return visible.map(item=>{
    const current=hasMain && item===items.at(-1);
    const first=item===items[0] && (hasHistory || row.openingKnown!=null);
    const time=germanTime(item.changedAt);
    const label=[first?(item.openingKnown?'Open':'First seen'):null,current?'Current':null].filter(Boolean).join(' · ');
    const clock=time.time.split(' ')[0];
    const date=time.date!==alert.date?time.date.slice(0,5)+' ':'';
    const zone=time.time.split(' ')[1]!==alert.time.split(' ')[1]?' '+time.time.split(' ')[1]:'';
    return {line:item.line,delta:item.delta,current,label,time:date+clock+zone,odds:both?item.odds:format(item.odds)};
  });
}

export function alertData({row,at,last=null,type='value'},timeline=[]) {
  const side=directions[row.side], both=!side;
  const market=marketTitles[row.market??'points']??'Player market';
  const main=snapshot(row,row.side);
  const hasValue=Number.isFinite(row.value);
  const value=hasValue?percent(row.value):null;
  const update=hasValue && Number.isFinite(last);
  const selection=side && row.tpLine!=null?side+' '+row.tpLine:null;
  const player=row.player+' – '+(selection?selection+' ':'')+(row.details?'Player markets':market);
  const fairSource=row.model?.derived?'Derived':row.model?'Est.':row.kind==='alt'?'ALT':'MAIN';
  const fairTarget=side && Number.isFinite(row.fdLine)?side+' '+row.fdLine:'—';
  const current=both?pair(main.over,main.under):format(main.odds);
  const columns=[];
  const hasTipico=Number.isFinite(row.tpLine);
  const hasFair=Number.isFinite(row.fair);
  if (hasTipico || hasFair) {
    columns.push({label:'FanDuel MAIN',value:main.line??'—',sub:current,tone:'fd'});
    if(hasTipico) columns.push({label:'Tipico MAIN',value:row.tpLine,sub:format(row.tpOdds),tone:'tp'});
    if(hasFair) columns.push({label:'Fair Odds ('+fairSource+')',value:format(row.fair,4),sub:fairTarget,tone:'fair'});
  } else if(Number.isFinite(main.line) && row.tipicoDisplay) {
    const tp=row.tipicoDisplay;
    columns.push({label:'FanDuel MAIN',value:main.line,sub:current,tone:'fd'},
      {label:'Tipico MAIN',value:tp.line,sub:pair(tp.over,tp.under),tone:'tp'});
  } else if(Number.isFinite(main.line)) {
    columns.push({label:'FanDuel MAIN',value:main.line,sub:row.previous!=null?'From '+row.previous:'',tone:'fd'});
    for (const k of ['over','under']) {
      const old=k==='over'?row.oldOver:row.oldUnder;
      columns.push({label:directions[k]+' Odds',value:format(row[k]),sub:old!=null?'From '+format(old):'',tone:'neutral'});
    }
  }
  const notes=[];
  if(row.tipicoDisplay && main.line!=null) {
    const change=row.previous!=null?row.previous+' → '+main.line:
      row.oldOver!=null||row.oldUnder!=null?'Previous: '+pair(row.oldOver,row.oldUnder):'';
    notes.push('Over / Under'+(change?' · '+change:''));
  }
  if(row.status) notes.push(row.status);
  for(const d of row.details?.slice(0,6)??[]) notes.push(d.name+' · '+format(d.old,4)+' → '+(d.odds==null?'Withdrawn':format(d.odds,4)));
  if(row.details?.length>6) notes.push('+'+(row.details.length-6)+' more changes in Full History');
  return {
    type,title:type==='value'?null:phase2Events[type]??'Player market update',
    value,previous:update?percent(last):null,alert:germanTime(at),start:germanTime(row.start,false)?.stamp??'Pending',
    game:row.game.replace(' @ ',' – '),player,columns,notes,
    history:compactHistory(timeline,row,at),oddsHeading:both?'Over / Under':side+' Odds'
  };
}

export function alertText(card) {
  const {title,value,previous,alert,start,game,player,columns,history,oddsHeading,notes}=card;
  const lines=[
    title && '<b>'+escapeHtml(title)+'</b>',
    value && (previous?'🔄 <b>VALUE UPDATE</b>\n<b>'+previous+' → '+value+'</b>':'<b>'+value+'</b>'),
    value && 'EV <b>'+value+'</b>',
    '🔔 Alert · '+alert.stamp,
    '🏀 <b>'+escapeHtml(game)+'</b>',
    '🕒 Game start · '+start,
    '🎯 <b>'+escapeHtml(player)+'</b>',
    ...columns.map(c=>c.label.replace('(Est.)','(Estimated)')+': <b>'+escapeHtml(c.value)+'</b>'+(c.sub?' · '+escapeHtml(c.sub):'')),
    ...notes.map(escapeHtml)
  ];
  if(history.length) {
    lines.push('<b>FD History · Line · '+oddsHeading+'</b>');
    for(const h of history) lines.push((h.current?'<b>':'')+h.time+(h.label?' · '+h.label:'')+' · '+h.line+
      (h.delta>0?' ↑':h.delta<0?' ↓':'')+' · '+h.odds+(h.current?'</b>':''));
  }
  return lines.filter(Boolean).join('\n');
}
