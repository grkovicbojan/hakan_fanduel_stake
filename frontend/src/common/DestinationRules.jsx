import { projects, PHASE2 } from '../../../shared/projects.mjs';
import { availableEvents, projectEvents, telegramProjectEvents } from '../../../shared/notificationRules.mjs';

const toggle = (values,key) => values.includes(key) ? values.filter(v=>v!==key) : [...values,key];

export function DestinationRules({form,change}) {
  const catalog = form.group ? telegramProjectEvents : projectEvents;
  const valueOnly = form.events.includes('value');
  function chooseEvent(key) {
    if (key === 'value' && !valueOnly) {
      const keep = form.events.filter(k=>!Object.hasOwn(projectEvents[PHASE2],k));
      change({events:[...keep,'value']});
    } else change({events:toggle(form.events,key)});
  }
  function choose(id) {
    const projects = toggle(form.projects,id);
    const allowed = availableEvents(projects, catalog);
    change({projects, ...(!projects.includes(PHASE2) && {photo:false,video:false}), events:form.events.filter(key=>Object.hasOwn(allowed,key))});
  }
  return <>
    <h3>Projects and events</h3>
    {projects.map(p=><div className="destination-project" key={p.id}>
      <label><input type="checkbox" checked={form.projects.includes(p.id)} onChange={()=>choose(p.id)}/> {p.label}</label>
      {form.projects.includes(p.id) && <div className="bot-options">
        {Object.entries(catalog[p.id]).map(([key,title])=><label key={key}>
          <input type="checkbox" checked={form.events.includes(key)}
            disabled={p.id===PHASE2 && valueOnly && key!=='value'} onChange={()=>chooseEvent(key)}/> {title}
        </label>)}
      </div>}
      {p.id===PHASE2 && valueOnly && <p className="small">
        Alert when the same line and side first meet the minimum. If no matching FanDuel price is posted, use a labeled Milestone estimate without waiting for ALT. Device push is unchanged.
      </p>}
    </div>)}
    <div className="grid">
      <label>Minimum value (%)<input required type="number" min="0" step="any" value={form.minimum} onChange={e=>change({minimum:e.target.value})}/></label>
      <label>FanDuel margin (%)<input required type="number" min="0" step="any" value={form.margin} onChange={e=>change({margin:e.target.value})}/></label>
    </div>
    <p className="small muted">The minimum applies to BetBurger percentages, Sportsbook above 100% and Phase 2 matching lines. Margin only adjusts Phase 2 prices. {valueOnly ? 'A line difference alone never triggers a value alert.' : 'Different lines have no value threshold.'}</p>
    {form.projects.includes(PHASE2) && <>
      <h3>Manual evidence sharing · Phase 2</h3>
      <div className="bot-options">
        <label><input type="checkbox" checked={form.photo} onChange={e=>change({photo:e.target.checked})}/> Allow screenshots</label>
        <label><input type="checkbox" checked={form.video} onChange={e=>change({video:e.target.checked})}/> Allow recordings</label>
      </div>
    </>}
  </>;
}
