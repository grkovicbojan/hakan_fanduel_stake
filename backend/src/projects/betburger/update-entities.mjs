// Rebuilds src/projects/betburger/data/betburger-entities.json from BetBurger's public ID page
// (https://www.betburger.com/api/entity_ids): bookmaker names, sports with
// their period codes, and market "variations" (market_and_bet_type).
//
//   node src/projects/betburger/update-entities.mjs                 # fetch the page
//   node src/projects/betburger/update-entities.mjs --from-file x   # parse a saved copy
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://www.betburger.com/api/entity_ids';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'betburger-entities.json');

const fromFile = process.argv.indexOf('--from-file');
const html = fromFile > -1
  ? fs.readFileSync(process.argv[fromFile + 1], 'utf8')
  : await (await fetch(SOURCE)).text();

const decode = s => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

// Cell text as non-empty lines: block-level tags become line breaks.
function cellLines(cellHtml) {
  const text = decode(cellHtml
    .replace(/<(br|\/div|\/p|\/li|\/tr|\/td|\/th|\/span)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
  return text.split('\n').map(s => s.trim()).filter(Boolean);
}

function tables(doc) {
  return [...doc.matchAll(/<table[\s\S]*?<\/table>/gi)].map(m =>
    [...m[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(r =>
      [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => cellLines(c[1]))));
}

const isNum = s => /^-?\d+$/.test(s);
const [bkTable, sportTable, variationTable] = tables(html);
if (!variationTable) throw new Error('Expected 3 tables on the entity page; the page layout changed.');

const bookmakers = {};
for (const row of bkTable.slice(1)) {
  const [id, name] = row.flat();
  if (isNum(id) && name) bookmakers[id] = name;
}

const sports = {};
for (const row of sportTable.slice(1)) {
  const lines = row.flat();
  const [id, name] = lines;
  if (!isNum(id) || !name) continue;
  const periods = {};
  for (let i = 2; i < lines.length - 1; i++) {
    if (isNum(lines[i]) && !isNum(lines[i + 1])) { periods[lines[i]] = lines[i + 1]; i++; }
  }
  sports[id] = { name, periods };
}

const variations = {};
for (const row of variationTable.slice(1)) {
  const [id, ...rest] = row.flat();
  if (isNum(id) && rest.length) variations[id] = rest.join(' ');
}

const data = { source: SOURCE, generatedAt: new Date().toISOString(), bookmakers, sports, variations };
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(data) + '\n');
console.log(`bookmakers ${Object.keys(bookmakers).length}, sports ${Object.keys(sports).length}, variations ${Object.keys(variations).length} -> ${out}`);
