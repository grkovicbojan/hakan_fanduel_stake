import { priceRow, defaults } from '../../../../shared/marketRules.mjs';
import { updateDefaults, valueDecision } from '../../../../shared/valueNotifications.mjs';

// Reprice on the destination's margin. Last means a provider-accepted message,
// not the previous observation or an attempted delivery.
export function valueAlertFor(event, group, last = null) {
  const source=event.row;
  if (event.account || !source?.compatible || source.superseded || !['main','alt'].includes(source.kind) ||
      !['over','under'].includes(source.side) || !Number.isFinite(source.tpOdds) || source.tpOdds<=1) return null;
  const row=priceRow(source,group);
  if (!row.equal || !Number.isFinite(row.fair) || row.fair<=1) return null;
  if (source.inputs || source.model) {
    if (!source.inputs || !row.model || row.fdOdds!=null || row.kind!=='alt') return null;
  } else if (!Number.isFinite(row.fdOdds) || row.fdOdds<=1) return null;
  const rules=group.updates ?? updateDefaults;
  if (!valueDecision(row.value,last,group.minimum ?? defaults.minimum,rules)) return null;
  return {type:'value',row,at:event.at,last,rules};
}

const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const percent = v => (v>0?'+':'')+v.toFixed(2)+'%';
const formats=new Map();
function gameTime(start,zone) {
  if (!start || !Number.isFinite(+new Date(start))) return 'Start time pending';
  if (!formats.has(zone)) formats.set(zone,new Intl.DateTimeFormat('de-DE',{
    timeZone:zone,day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }));
  return formats.get(zone).format(new Date(start)).replace(', ', ' · ');
}

function eventButtons(row) {
  const buttons=[];
  for (const [name,raw,style] of [['FanDuel',row.fdUrl,'primary'],['Tipico',row.tpUrl,'success']]) {
    if (!raw) continue;
    try {
      const url=new URL(raw);
      if (url.protocol!=='https:' || url.username || url.password) continue;
      if (name==='FanDuel') {
        if (url.hostname!=='sportsbook.fanduel.com' || !url.pathname.endsWith('-'+row.fdGame)) continue;
        url.searchParams.set('tab','player-points');
      } else if (!/(^|\.)tipico\.(de|at|com)$/.test(url.hostname) ||
          url.pathname.match(/\/event\/(\d+)\/?$/)?.[1]!==String(row.tpGame)) continue;
      buttons.push({text:name+' ↗️',url:url.href,style});
    } catch { /* Do not substitute a home page for an unavailable event. */ }
  }
  return buttons.length ? {inline_keyboard:[buttons]} : null;
}

export function valueMessage({row,at,last=null,rules=updateDefaults}) {
  const derived=!!row.model?.derived;
  const estimated=!!row.model && !derived;
  const source = derived ? 'Derived from ALT Over' : estimated ? 'Milestone estimate' : 'FanDuel '+row.kind.toUpperCase();
  const value=percent(row.value), change=last==null ? null : percent(last)+' → '+value;
  const selection=(row.side==='over'?'Over ':'Under ')+row.tpLine;
  const fair=row.fair.toFixed(4), tipico=row.tpOdds.toFixed(2);
  const game=row.game.replace(' @ ',' – ');
  const player=row.player+' – '+selection+' Points';
  const start=gameTime(row.start,rules.zone);
  const fairLabel='Fair Odds'+(estimated?' (Estimated)':derived?' (Derived)':'');
  const subject=[row.player,selection,source,change ?? value].join(' · ');
  const text=[
    change ? '🔄 <b>VALUE UPDATE</b>\n<b>'+change+'</b>' : '🟢 <b>'+value+' VALUE</b>',
    '🏀 <b>'+esc(game)+'</b>',
    '🕒 '+start,
    '🎯 <b>'+esc(player)+'</b>',
    fairLabel+': <b>'+fair+'</b>',
    'Tipico Odds: <b>'+tipico+'</b>'
  ].join('\n');
  // Diagnostic detail is retained only in the private delivery log.
  const [line,over,under]=row.inputs?.main ?? [];
  const snapshot=[
    'Value '+value+' · '+row.player+' · '+selection, row.game+' · Player Points',
    change && 'VALUE UPDATE · '+change, 'Tipico MAIN '+selection+' @ '+row.tpOdds.toFixed(4),
    derived ? 'Complement of ALT Over @ '+row.inputs.opposite.toFixed(4) : estimated ?
      'FanDuel Milestone estimate · '+row.model.samples+' milestones · Not a posted price' :
      source+' '+selection+' @ '+row.fdOdds.toFixed(4),
    (estimated?'Estimated fair odds ':derived?'Derived fair odds ':'Adjusted odds ')+fair+' · Margin '+row.margin+'%',
    'Observed '+new Date(at).toISOString(), 'Start '+start+' · '+rules.zone,
    estimated && 'Milestones: '+row.inputs.milestones.map(([x,o])=>(x+0.5)+'+ @ '+o.toFixed(4)).join(' · '),
    row.model?.anchored && 'MAIN anchor '+line+' · Over '+over.toFixed(4)+' / Under '+under.toFixed(4)
  ].filter(Boolean).join('\n');
  const card={value,change,game,player,start,fairLabel,fair,tipico,down:last!=null && row.value<last};
  const caption = (change ? '🔄 <b>VALUE UPDATE</b> '+change : '🟢 <b>'+value+' VALUE</b>')+' · '+esc(player);
  return {text,subject,snapshot,card,caption,keyboard:eventButtons(row)};
}
