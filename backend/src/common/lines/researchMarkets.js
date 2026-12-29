import {americanToDecimal,decodeEntities,playerKey} from './normalize.js';

export function numericMarket(text) {
  const label=text.toLowerCase().replace(/\s+/g,'').replaceAll('&','+');
  if (/^reb(ounds?|s)?$/.test(label)) return 'rebounds';
  if (/^assists?$|^asts?$/.test(label)) return 'assists';
  if (label==='pra' || /^(?:points|pts)\+?(?:rebounds|rebs|reb)\+?(?:assists|asts|ast)$/.test(label)) return 'pra';
  return null;
}

// Separate full-game player tabs. Do not reinterpret incomplete accordions
// as withdrawals or accept period, team, fantasy or two-stat combinations.
export function researchProps(html) {
  const rows=new Map(),sections=new Set();
  for(const [,chunk] of String(html).matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const head=chunk.match(/aria-label="([^"]+)" role="button" aria-expanded="true"/);
    if (!head || /aria-label="Show more"|aria-busy="true"/i.test(chunk)) continue;
    const title=decodeEntities(head[1]).trim();
    const main=title.match(/^Player (.+)$/i),alt=title.match(/^(.+) - Alt (.+)$/i),step=title.match(/^([1-9]\d*)\+ (.+)$/i);
    const market=numericMarket(alt?.[2]??step?.[2]??main?.[1]??'');
    if(!market) continue;
    const source=alt?'alt':step?'milestone':'main';
    for (const [,label] of chunk.matchAll(/aria-label="([^"]+)" role="button" aria-selected="(?:true|false)"/g)) {
      const text=decodeEntities(label).trim();
      let name,line,price,side;
      if (step) {
        const value=text.startsWith(title+', ')?text.slice(title.length+2):text;
        const m=value.match(/^([^,]+), ([+−-]?\d+|EVEN)(?: Odds)?$/i);
        if(!m) continue;
        name=m[1];price=m[2];line=Number(step[1])-0.5;side='over';
      } else if (alt) {
        if(!text.startsWith(title+', ')) continue;
        const m=text.slice(title.length+2).match(/^(\d+(?:\.\d+)?) (Over|Under), ([+−-]?\d+|EVEN) Odds$/i);
        if(!m) continue;
        name=alt[1];price=m[3];line=Number(m[1]);side=m[2].toLowerCase();
      } else {
        const m=text.match(/^(.+), (Over|Under) (\d+(?:\.\d+)?), ([+−-]?\d+|EVEN) Odds$/i);
        if(!m) continue;
        name=m[1];price=m[4];line=Number(m[3]);side=m[2].toLowerCase();
      }
      const key=playerKey(name),odds=americanToDecimal(price);
      if(!key || !odds || !Number.isFinite(line)) continue;
      const section=market+':'+source+(alt?':'+key:step?':'+step[1]:'');
      sections.add(section);
      rows.set([market,key,source,side,line].join(':'),{market,source,section,side,line,odds,playerName:name,playerKey:key});
    }
  }
  return {rows:[...rows.values()],sections:[...sections]};
}
