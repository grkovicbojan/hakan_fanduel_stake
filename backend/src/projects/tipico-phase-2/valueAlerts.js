import { meets, priceRow } from '../../../../shared/marketRules.mjs';

// Only compare the same Tipico selection. A different MAIN line can be a useful
// reference on the board but it has no comparable value of its own.
function qualify(row, rules) {
  if (!row?.compatible || row.superseded || !['main','alt'].includes(row.kind) ||
      !['over','under'].includes(row.side) || !Number.isFinite(row.tpOdds) || row.tpOdds <= 1) return null;
  const priced = priceRow(row, rules);
  if (!priced.equal || !meets(priced.value, rules.minimum)) return null;
  if (row.inputs || row.model) {
    // Reprice the original samples at this group's margin. Never count the
    // margin twice or substitute a synthetic quote for a posted price.
    if (!row.inputs || !priced.model || row.fdOdds != null || row.kind !== 'alt') return null;
  } else if (!priced.relevant || !(row.fdOdds > 1)) return null;
  return priced;
}

export function valueAlertFor(event, rules) {
  if (event.account) return null;
  const row = qualify(event.row, rules);
  if (!row) return null;
  // A change of source (estimate → ALT → MAIN) is not a second opportunity
  // if this exact game, player, direction and target remained above the cutoff.
  const prior = qualify(event.prior, rules);
  if (prior?.bet === row.bet) return null;
  return { type:'value', row, at:event.at };
}

export function valueMessage({row,at}) {
  const source = row.model ? 'Milestone estimate' : 'FanDuel ' + row.kind.toUpperCase();
  const value = '+' + row.value.toFixed(2) + '%';
  const selection = (row.side === 'over' ? 'Over ' : 'Under ') + row.tpLine;
  const fair = row.fair.toFixed(4);
  const tipico = row.tpOdds.toFixed(4);
  const timestamp = new Date(at).toISOString();
  const subject = [row.player,selection,source,value].join(' · ');
  const inputs = row.inputs;
  const milestones = inputs?.milestones.map(([line,odds]) => (line+0.5)+'+ @ '+odds.toFixed(4));
  const [line,over,under] = inputs?.main ?? [];
  const snapshot = [
    'Value ' + value + ' · ' + row.player + ' · ' + selection,
    row.game + ' · Player Points',
    'Tipico MAIN ' + selection + ' @ ' + tipico,
    row.model ? 'FanDuel Milestone estimate · ' + row.model.samples + ' milestones · Not a posted price'
      : source + ' ' + selection + ' @ ' + row.fdOdds.toFixed(4),
    (row.model ? 'Estimated fair odds ' : 'Adjusted odds ') + fair + ' · Margin ' + row.margin + '%',
    'Observed ' + timestamp,
    !row.verified && 'Indicative value · Settlement not verified',
    milestones && 'Milestones: ' + milestones.join(' · '),
    row.model?.anchored && 'MAIN anchor ' + line + ' · Over ' + over.toFixed(4) + ' / Under ' + under.toFixed(4)
  ].filter(Boolean).join('\n');
  return {text:[snapshot,row.fdUrl,row.tpUrl].filter(Boolean).join('\n'),subject,snapshot};
}
