export const telegramTimeZone = 'Europe/Berlin';

// Values and thresholds are percentages. Changes are percentage points.
export const updateDefaults = Object.freeze({
  useMinimum: true, decreases: false, useDrop: true, drop: 1,
  useRise: true, rise: 1, useFloor: false, floor: 5,
  useLevels: false, levels: [], combine: 'all',
  zone: telegramTimeZone, format: 'photo'
});

export function updateRules(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rules = {};
  for (const [name,fallback] of Object.entries(updateDefaults)) {
    const value = Object.hasOwn(input,name) ? input[name] : fallback;
    if (typeof value !== typeof fallback ||
        (typeof value==='number' && (!Number.isFinite(value) || value<0))) return null;
    rules[name]=value;
  }
  if (!['all','any'].includes(rules.combine) || !['photo','text'].includes(rules.format) ||
      !Array.isArray(rules.levels) || (rules.useLevels && !rules.levels.length) ||
      !rules.levels.every(n=>Number.isFinite(n) && n>=0)) return null;
  rules.levels=[...new Set(rules.levels)].sort((a,b)=>a-b);
  // Accept old saved preferences, but use German time for every destination.
  if (rules.zone !== telegramTimeZone) {
    try { new Intl.DateTimeFormat('en-GB',{timeZone:rules.zone}); } catch { return null; }
    rules.zone = telegramTimeZone;
  }
  return rules;
}

const atLeast = (a,b) => a>=b || b-a<=1e-12;
export function valueDecision(current, last, minimum, rules) {
  if (!Number.isFinite(current)) return false;
  if (last==null) return current>0 && (!rules.useMinimum || atLeast(current,minimum));
  if (!Number.isFinite(last) || current.toFixed(2)===last.toFixed(2)) return false;
  if (current<last) return rules.decreases && (!rules.useDrop || atLeast(last-current,rules.drop));
  if (current<=0) return false;
  const tests=[];
  if (rules.useRise) tests.push(atLeast(current-last,rules.rise));
  if (rules.useFloor) tests.push(atLeast(current,rules.floor));
  if (rules.useLevels) tests.push(rules.levels.some(n=>!atLeast(last,n) && atLeast(current,n)));
  return !!tests.length && (rules.combine==='all' ? tests.every(Boolean) : tests.some(Boolean));
}
