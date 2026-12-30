import { priceRow, defaults } from '../../../../shared/marketRules.mjs';
import { updateDefaults, valueDecision } from '../../../../shared/valueNotifications.mjs';
import {alertData,alertText,eventButtons} from './alertData.js';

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

const percent = v => (v>0?'+':'')+v.toFixed(2)+'%';

export function valueMessage(event,timeline=[]) {
  const {row,at,last=null}=event;
  const derived=!!row.model?.derived;
  const estimated=!!row.model && !derived;
  const source = derived ? 'Derived from ALT Over' : estimated ? 'Milestone estimate' : 'FanDuel '+row.kind.toUpperCase();
  const value=percent(row.value), change=last==null ? null : percent(last)+' → '+value;
  const selection=(row.side==='over'?'Over ':'Under ')+row.tpLine;
  const fair=row.fair.toFixed(4);
  const subject=[row.player,selection,source,change ?? value].join(' · ');
  const card=alertData(event,timeline);
  const {alert,start}=card;
  const text=alertText(card);
  // Diagnostic detail is retained only in the private delivery log.
  const [line,over,under]=row.inputs?.main ?? [];
  const snapshot=[
    'Value '+value+' · '+row.player+' · '+selection, row.game+' · Player Points',
    change && 'VALUE UPDATE · '+change, 'Tipico MAIN '+selection+' @ '+row.tpOdds.toFixed(4),
    derived ? 'Complement of ALT Over @ '+row.inputs.opposite.toFixed(4) : estimated ?
      'FanDuel Milestone estimate · '+row.model.samples+' milestones · Not a posted price' :
      source+' '+selection+' @ '+row.fdOdds.toFixed(4),
    (estimated?'Estimated fair odds ':derived?'Derived fair odds ':'Adjusted odds ')+fair+' · Margin '+row.margin+'%',
    'Observed '+new Date(at).toISOString(), 'Alert '+alert.stamp, 'Start '+start,
    estimated && 'Milestones: '+row.inputs.milestones.map(([x,o])=>(x+0.5)+'+ @ '+o.toFixed(4)).join(' · '),
    row.model?.anchored && 'MAIN anchor '+line+' · Over '+over.toFixed(4)+' / Under '+under.toFixed(4)
  ].filter(Boolean).join('\n');
  return {text,subject,snapshot,card,keyboard:eventButtons(row)};
}
