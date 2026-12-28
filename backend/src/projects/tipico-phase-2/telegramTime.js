import { telegramTimeZone } from '../../../../shared/valueNotifications.mjs';

// Resolve each instant separately: the alert and tip-off can straddle
// midnight or the daylight-saving transition in Germany.
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone:telegramTimeZone, timeZoneName:'short', hourCycle:'h23',
  year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit'
});

export function germanTime(instant, seconds=true) {
  if (instant == null || !Number.isFinite(+new Date(instant))) return null;
  const p = Object.fromEntries(clock.formatToParts(new Date(instant)).map(({type,value})=>[type,value]));
  const date = [p.day,p.month,p.year].join('.');
  const time = p.hour+':'+p.minute+(seconds ? ':'+p.second : '')+' '+p.timeZoneName;
  return {date,time,stamp:date+' · '+time};
}
