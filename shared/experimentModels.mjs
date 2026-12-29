import { estimateCurve, fairOdds } from './marketRules.mjs';

// Frozen experiment v1. Production never imports this module. All models
// receive a whitelist of inputs; neither side of the ALT is an input.
export const margin = 7;
const logit = p => Math.log(p / (1 - p));
const validOdds = x => Number.isFinite(x) && x > 1;

// Weighted quadratic least squares in logit space. Center the coordinates
// on the target so the intercept is the fitted logit we need. Orthogonalize
// x and x² to avoid a poorly conditioned normal-equation matrix.
function fit(points, target, side) {
  let weight=0, sx=0, sy=0;
  const rows=points.map(([line,p])=>{
    const x=line-target, y=logit(p), w=1/(1+Math.abs(x));
    weight+=w; sx+=w*x; sy+=w*y;
    return {x,y,w};
  });
  const mean=sx/weight;
  let variance=0, third=0, slope=0;
  for (const {x,y,w} of rows) {
    const u=x-mean;
    variance+=w*u*u;
    third+=w*u*u*u;
    slope+=w*u*y;
  }
  if (!(variance>1e-10)) return 'unstable';
  const quadratic = u => u*u - variance/weight - u*third/variance;
  let norm=0, projection=0;
  for (const {x,y,w} of rows) {
    const q=quadratic(x-mean);
    norm+=w*q*q;
    projection+=w*q*y;
  }
  if (!(norm>1e-10)) return 'unstable';
  const intercept=sy/weight - mean*slope/variance + quadratic(-mean)*projection/norm;
  const fair=1+Math.exp(side==='over' ? -intercept : intercept);
  return validOdds(fair) ? fair : 'unstable';
}

export function predict({main,milestones},target,side,marginPercent=margin) {
  const unavailable = reason => [reason,reason,reason];
  if (!Number.isInteger(target+0.5) || !['over','under'].includes(side)) return unavailable('unsupported');
  // Exclude equivalent prices rather than measuring a lookup as interpolation.
  if (main[0]===target || milestones.some(([x])=>x===target)) return unavailable('direct');
  if (milestones.length<3) return unavailable('sparse');
  const sorted=[...milestones].sort((a,b)=>a[0]-b[0]);
  if (sorted.some(([x,o],i)=>!Number.isFinite(x) || !validOdds(o) ||
    (i>0 && (x<=sorted[i-1][0] || o<sorted[i-1][1])))) return unavailable('inconsistent');
  const current=estimateCurve({main,milestones:sorted},target,side,marginPercent);
  const base=current?.fair ?? 'support';
  const [x,over,under]=main;
  if (!Number.isInteger(x+0.5) || !validOdds(over) || !validOdds(under)) return [base,'main','main'];
  const anchor=[x,under/(over+under)];
  const points=sorted.map(([line,odds])=>[line,1/fairOdds(odds,false,marginPercent)]);
  const below=points.filter(([line])=>line<target), above=points.filter(([line])=>line>target);
  if (!below.length || !above.length || above[0][0]-below.at(-1)[0]>10) return [base,'support','support'];
  const local=below.length>=2 && above.length>=2
    ? fit([...below.slice(-2),...above.slice(0,2),anchor],target,side) : 'neighbors';
  return [base,local,fit([...points,anchor],target,side)];
}
