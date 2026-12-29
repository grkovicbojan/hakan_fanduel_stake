export const marketNames={points:'Player Points',rebounds:'Rebounds',assists:'Assists',pra:'Points + Rebounds + Assists'};
export const sources={main:'MAIN',alt:'Posted ALT',derived:'Derived from ALT',estimated:'Milestone estimate'};
export const directions={over:'Over',under:'Under'};
export const valueCuts=[2,3,4,5,6,7,8,10,12,15,20,30];
export const oddsCuts=[1.30,1.50,1.70,2,2.50];
export const errorCuts=[1,...valueCuts];
export function validCuts(list) {
  return Array.isArray(list) && list.length>0 && list.every((n,i)=>Number.isFinite(n) && n>0 && (!i || n>list[i-1]));
}
export function parseCuts(text) {
  const cuts=text.trim().split(/[,;\s]+/).map(Number);
  if (!validCuts(cuts)) throw Error('Use increasing positive numbers separated by commas.');
  return cuts;
}
export function ranges(cuts,suffix='') {
  return ['< '+cuts[0]+suffix,...cuts.map((v,i)=>i===cuts.length-1?v+suffix+'+':v+' – < '+cuts[i+1]+suffix)];
}
export function bucket(value,cuts) {
  const i=cuts.findIndex(x=>value<x && x-value>1e-12);
  return i===-1?cuts.length:i;
}
export const defaultsForStudy={
  enabled:true, minimum:2, margin:7, markets:Object.keys(marketNames),
  sides:Object.keys(directions), sources:Object.keys(sources), valueCuts, oddsCuts
};
