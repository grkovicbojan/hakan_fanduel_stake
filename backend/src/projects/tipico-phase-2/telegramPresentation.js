import {alertData,alertText,eventButtons} from './alertData.js';
import {valueMessage} from './valueAlerts.js';
import {renderValueCard} from './valueCard.js';

export async function presentAlert(event,history,expired,format='photo') {
  const rows=await history(event.row);
  if(expired()) return null;
  const message=event.type==='value'?valueMessage(event,rows):ordinary(event,rows);
  const presentation={keyboard:message.keyboard,expired};
  if(format==='photo') {
    try { presentation.photo=await renderValueCard(message.card); }
    catch { /* HTML and the same keyboard remain available. */ }
  }
  if(expired()) return null;
  return {...message,presentation};
}

function ordinary(event,rows) {
  const card=alertData(event,rows);
  const {tipicoDisplay:tp}=event.row;
  const links=tp?{...event.row,tpGame:tp.game,tpUrl:tp.url}:event.row;
  return {text:alertText(card),keyboard:eventButtons(links),card};
}
