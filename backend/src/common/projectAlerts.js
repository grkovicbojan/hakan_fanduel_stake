import { BETBURGER, PHASE1, SPORTSBOOK, projectById } from '../../../shared/projects.mjs';
import { groupEvents } from '../../../shared/notificationRules.mjs';
import { getDashboardRows } from '../projects/sportsbook/db/comparisonRepo.js';
import { mainComparisons } from '../projects/tipico-phase-1/router.js';
import { all, one } from './db/portal.js';

// Phase 2 already emits individual events. The other three projects expose
// snapshots. Use the same freshness and matching rules as their dashboards.
export function projectSources(db) {
  return {
    [BETBURGER]: async () => (await all(db,`SELECT key,event_name,market_label,feed_id,percent_last,target_odds,reference_odds
      FROM opportunities WHERE gone_ms IS NULL AND last_seen_ms>$1`,[Date.now()-300000])).map(r=>({
        key:r.key, subject:r.event_name, value:r.percent_last, first:'bbNew', change:'bbChange',
        text:[r.event_name,r.feed_id,r.market_label,r.target_odds,r.reference_odds,r.percent_last+'%'].join(' · ')
      })),
    [SPORTSBOOK]: async () => (await getDashboardRows(0)).map(r=>({
      key:JSON.stringify([r.name,r.category,r.baseline_match_url,r.comparison_match_url]), subject:r.name,
      value:r.arbitrage-100, first:'sbNew', change:'sbChange',
      text:[r.name,r.category,r.baseline_value,r.comparison_value,(r.arbitrage-100).toFixed(3)+'%'].join(' · ')
    })),
    [PHASE1]: async () => (await mainComparisons()).map(r=>({
      key:JSON.stringify([r.fdGameId,r.playerKey,r.otherGameId]), subject:r.player, first:'p1New', change:'p1Odds',
      line:r.fdLine+':'+r.otherLine,
      text:r.game+' · '+r.player+' · '+r.side+' · FanDuel '+r.fdLine+' @ '+r.fdOdds+' · Tipico '+r.otherLine+' @ '+r.otherOdds
    }))
  };
}

export function snapshotChanges(rows, previous, group) {
  const next = new Map(), events = [];
  for (const row of rows) {
    if (row.value !== undefined && (!Number.isFinite(row.value) || row.value<group.minimum)) continue;
    next.set(row.key,row);
    if (!previous) continue; // First read after setup, a rules change or restart is a baseline.
    const prior = previous.get(row.key);
    if (prior?.text===row.text) continue;
    const category = !prior ? row.first : prior.line!==row.line ? 'p1Line' : row.change;
    if (group.events.includes(category)) events.push({...row,category});
  }
  return {next,events};
}

export class ProjectAlerts {
  constructor(bots, sources = projectSources(bots.db)) {
    this.bots = bots;
    this.sources = sources;
    this.previous = new Map();
  }

  async scan() {
    const groups = await all(this.bots.db,`SELECT revision,routing,events,minimum FROM account_telegram
      WHERE enabled AND routing->>'owner'=$1`,[this.bots.admin]);
    const active = new Set(groups.map(g=>g.revision));
    for (const rev of this.previous.keys()) if (!active.has(rev)) this.previous.delete(rev);
    await Promise.all(Object.entries(this.sources).map(async ([project,read])=>{
      const targets = groups.filter(g=>g.routing.projects.includes(project));
      if (!targets.length) return;
      let rows;
      try { rows=await read(); }
      catch { console.warn('Could not read notification source:',project); return; }
      const sent = new Set();
      for (const group of targets) {
        const cache = this.previous.get(group.revision) ?? new Map();
        this.previous.set(group.revision,cache);
        const {next,events} = snapshotChanges(rows,cache.get(project),group);
        cache.set(project,next);
        // Batch simultaneous changes by category; never replay a stale snapshot.
        const batches = [];
        for (const event of events) {
          const text = event.text.slice(0,3500);
          let batch = batches.find(b=>b.category===event.category && b.text.length+text.length<3900);
          if (!batch) {
            batch={category:event.category,text:projectById[project].label+' · '+groupEvents[event.category],subjects:[]};
            batches.push(batch);
          }
          batch.text+='\n'+text;
          batch.subjects.push(event.subject);
        }
        for (const batch of batches) {
          if (this.stopped) return;
          const current=await one(this.bots.db,'SELECT * FROM account_telegram WHERE revision=$1 AND enabled',[group.revision]);
          if (!current) break;
          try {
            const config = this.bots.open(current);
            const key = JSON.stringify([config.token,config.chat,batch.text]);
            if (sent.has(key)) continue;
            sent.add(key);
            await this.bots.sendRow(current,batch.text,{config,project,category:batch.category,
              subject:batch.subjects.join(', '),expires:Date.now()+60000});
          } catch { console.warn('Project notification failed:',project); }
        }
      }
    }));
  }

  start() {
    let cleaned = 0;
    const tick = () => {
      if (this.pending || this.stopped) return;
      this.pending = (async () => {
        if (Date.now()-cleaned>60000) {
          await this.bots.history.clean();
          cleaned=Date.now();
        }
        await this.scan();
      })().catch(()=>console.warn('Could not refresh project notifications.')).finally(()=>{this.pending=null;});
    };
    this.timer = setInterval(tick,10000);
    this.timer.unref();
    tick();
  }

  async stop() {
    this.stopped=true;
    clearInterval(this.timer);
    await this.pending;
  }
}
