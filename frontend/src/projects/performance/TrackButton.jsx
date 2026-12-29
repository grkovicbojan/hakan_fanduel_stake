import { useState } from 'react';
import {call} from '../../common/http.js';
import {useConfirmation} from '../../common/Confirmation.jsx';
import {sources,marketNames} from '../../../../shared/research.mjs';

export const getStudy=(path,signal)=>call('GET','/api/performance'+path,undefined,{},signal);
export function TrackButton({pick,comparison,onSaved}) {
  const ask=useConfirmation();
  const [busy,setBusy]=useState(false);
  const [tracked,setTracked]=useState(false);
  async function add() {
    setBusy(true);
    try {
      const row=pick??(await getStudy('/picks')).find(p=>p.id===comparison.bet);
      if (!row) throw Error('A matching price is no longer available.');
      if (row.tracked) { setTracked(true);return; }
      if(!await ask({icon:'send',title:'Record a paper bet?',action:'Track Bet',
        message:<><strong>{row.player} · {marketNames[row.market]} · {row.side} {row.line}</strong><br/>{row.game}<br/>
          Tipico {row.tpOdds.toFixed(4)} · Fair FD {row.fair.toFixed(4)} ({sources[row.source]})<br/>
          Value {row.value.toFixed(2)}% · Study margin {row.margin}%<br/><br/>
          One simulated unit in the shared study. Only one entry per player per game. No real wager.</>})) return;
      const {id,tpOdds,fair,source}=row;
      await call('POST','/api/performance/track',{id,tpOdds,fair,source});
      setTracked(true);onSaved?.();
    } catch(e) {
      await ask({icon:'send',title:'Entry not recorded',message:e.message,action:'Close'});
    } finally {setBusy(false);}
  }
  return <button disabled={busy||tracked||!!pick?.tracked} onClick={add}>{busy?'Checking…':tracked||pick?.tracked?'Tracked':'Track Bet'}</button>;
}
