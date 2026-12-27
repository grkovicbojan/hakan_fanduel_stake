import { updateDefaults, updateRules } from '../../../shared/valueNotifications.mjs';
import './value-rules.css';

export function notificationPayload(form) {
  const raw={...updateDefaults,...form.updates};
  if (typeof raw.levels==='string') {
    raw.levels=raw.levels.trim() ? raw.levels.trim().split(/[,;\s]+/).map(Number) : [];
  }
  const number = v => v==='' ? NaN : Number(v);
  const updates=updateRules({...raw,drop:number(raw.drop),rise:number(raw.rise),floor:number(raw.floor)});
  if (!updates) throw Error('Enter non-negative limits, valid thresholds and a valid time zone.');
  const minimum=number(form.minimum), margin=number(form.margin);
  if (![minimum,margin].every(n=>Number.isFinite(n)&&n>=0)) throw Error('Check the minimum Value and margin.');
  return {updates,minimum,margin};
}

export function PersonalEvents({form,change}) {
  const only=form.events.includes('value');
  return <div className="bot-options">
    {Object.entries(form.options).map(([key,title])=><label key={key}>
      <input type="checkbox" checked={form.events.includes(key)} disabled={only && key!=='value'}
        onChange={e=>change({events:!e.target.checked ? form.events.filter(k=>k!==key) :
          key==='value' ? ['value'] : [...form.events,key]})}/> {title}
    </label>)}
  </div>;
}

export function ValueRules({form,change}) {
  const settings={...updateDefaults,...form.updates};
  const patch=next=>change({updates:{...settings,...next}});
  const toggle=(key,title,disabled=false)=><label className="vr-toggle">
    <input type="checkbox" checked={settings[key]} disabled={disabled} onChange={e=>patch({[key]:e.target.checked})}/> {title}
  </label>;
  const field=(key,title,disabled=false)=><label className="vr-number">{title}
    <input required type="number" inputMode="decimal" min="0" step="any" disabled={disabled}
      value={settings[key]} onChange={e=>patch({[key]:e.target.value})}/>
  </label>;
  return <section className="value-rules">
    <h3>Telegram · Value alerts</h3>
    <p>Changes are measured from the last successful notification for this player, game, side and Tipico line. No upper limit.</p>
    <h4>First alert</h4>
    {toggle('useMinimum','Require minimum Value')}
    <div className="vr-grid">
      <label className="vr-number">First minimum Value (%)<input type="number" min="0" step="any" required value={form.minimum}
        disabled={!settings.useMinimum && !form.group} onChange={e=>change({minimum:e.target.value})}/></label>
      <label className="vr-number">FanDuel margin (%)<input type="number" min="0" step="any" required value={form.margin}
        onChange={e=>change({margin:e.target.value})}/></label>
    </div>
    <h4>When Value increases</h4>
    <div className="vr-grid">
      {toggle('useRise','Require a minimum increase')}
      {field('rise','Increase (percentage points)',!settings.useRise)}
      {toggle('useFloor','Require an overall Value')}
      {field('floor','Minimum overall Value (%)',!settings.useFloor)}
      {toggle('useLevels','Cross a custom threshold')}
      <label className="vr-number">Thresholds (%)<input type="text" placeholder="3, 5, 7.5, 10"
        value={Array.isArray(settings.levels)?settings.levels.join(', '):settings.levels}
        disabled={!settings.useLevels} required onChange={e=>patch({levels:e.target.value})}/></label>
    </div>
    <label className="vr-number">Combine enabled increase rules
      <select value={settings.combine} onChange={e=>patch({combine:e.target.value})}>
        <option value="all">All must match (AND)</option><option value="any">Any may match (OR)</option>
      </select>
    </label>
    <p>From 2% to 3% is an increase of 1 point. No increase rules selected means no upward updates.</p>
    <h4>When Value decreases</h4>
    {toggle('decreases','Send decreases, including drops below the initial minimum')}
    <div className="vr-grid">
      {toggle('useDrop','Require a minimum drop',!settings.decreases)}
      {field('drop','Drop (percentage points)',!settings.decreases || !settings.useDrop)}
    </div>
    <h4>Message</h4>
    <div className="vr-grid">
      <label className="vr-number">Format<select aria-label="Format" value={settings.format} onChange={e=>patch({format:e.target.value})}>
        <option value="photo">Compact image</option><option value="text">HTML text · fastest</option>
      </select></label>
      <label className="vr-number">Game time zone<select aria-label="Game time zone" value={settings.zone} onChange={e=>patch({zone:e.target.value})}>
        {[...new Set([settings.zone,'Europe/Berlin','UTC',Intl.DateTimeFormat().resolvedOptions().timeZone,...(Intl.supportedValuesOf?.('timeZone') ?? [])])].map(z=><option key={z}>{z}</option>)}
      </select></label>
    </div>
  </section>;
}
