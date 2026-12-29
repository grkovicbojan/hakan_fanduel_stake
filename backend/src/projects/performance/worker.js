import {savedPages,ensureLineSchema} from '../../common/lines/store.js';
import {logger} from '../../common/lib/logger.js';
import {initStudy,scanStudy} from './store.js';
import {settleDue} from './settle.js';

// Never wait for network results inside the comparison or collection queues.
export async function startStudy(monitor,allowScores) {
  await ensureLineSchema();
  await initStudy();
  let stopped=false,pending=new Map(),reading,grading,followup,dirty=false;
  const pages=[];
  const observe=page=>{
    if (page.rows.length && monitor.ready) pages.push(page);
    scan();
  };
  const fail=e=>logger.warn('Performance Tracker will retry',{error:e.message});
  function scan(){
    if(stopped || !monitor.ready) return;
    if(reading){dirty=true;return;}
    const observations=pages.splice(0);
    reading=scanStudy(pending,observations).then(next=>{
      pending=next;
      if(!stopped && next.size && !followup) followup=setTimeout(()=>{followup=null;scan();},1050);
    }).catch(error=>{
      // Do not allow an extended database outage to grow memory indefinitely.
      pages.unshift(...observations.slice(-100));
      fail(error);
    }).finally(()=>{
      reading=null;
      if(dirty){dirty=false;scan();}
    });
  }
  function grade(){
    if(!stopped && !grading && allowScores && monitor.ready)
      grading=settleDue().catch(fail).finally(()=>{grading=null;});
  }
  const poll=setInterval(scan,15000),scores=setInterval(grade,60000);
  savedPages.on('paper',observe);
  savedPages.on('live',scan);
  scan();
  return async()=>{
    stopped=true;
    savedPages.off('paper',observe);
    savedPages.off('live',scan);
    clearInterval(poll);clearInterval(scores);
    await Promise.all([reading,grading]);
    clearTimeout(followup);
  };
}
