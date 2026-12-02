import { useMemo, useState } from 'react';

// A table that can be sorted (click a column name) and filtered (type in the box under it).
//
// columns: [{ key, label,
//   value?:  row => value used for sorting and number filters (default row[key]),
//   text?:   row => text searched by the filter box (default: the value as text),
//   render?: row => cell content (default: the text),
//   sort?: false, filter?: false, className?: row => string }]
//
// Filter box: text = "contains", any case. On number columns also >5, <5, >=5, <=5, =5.
// Rows are shown in pages (pageSize rows each; the reader can change it).
export const FILTER_HELP = 'Type to filter (contains). Numbers: >5, <5, >=5, <=5, =5';
const PAGE_SIZES = [10, 25, 50, 100];
const NUMBER_FILTER = /^\s*(>=|<=|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*$/;

const valueOf = (col, row) => (col.value ? col.value(row) : row[col.key]);
const textOf = (col, row) => {
  if (col.text) return String(col.text(row) ?? '');
  const v = valueOf(col, row);
  return v == null ? '' : String(v);
};
const isEmpty = v => v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v));

function matches(col, row, filter) {
  const m = filter.match(NUMBER_FILTER);
  if (m) {
    const v = valueOf(col, row);
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    const n = Number(m[2]);
    return { '>': v > n, '<': v < n, '>=': v >= n, '<=': v <= n, '=': v === n }[m[1]];
  }
  return textOf(col, row).toLowerCase().includes(filter.trim().toLowerCase());
}

function compare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export default function DataTable({ rows, columns, rowKey, onRowClick, rowClass, empty = 'Nothing here yet.', className, pageSize = 25 }) {
  const [sort, setSort] = useState(null); // { key, dir: 1 | -1 }
  const [filters, setFilters] = useState({});
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(pageSize);

  const shown = useMemo(() => {
    const active = columns.filter(c => c.filter !== false && filters[c.key]?.trim());
    let out = active.length ? rows.filter(r => active.every(c => matches(c, r, filters[c.key]))) : rows;
    const col = sort && columns.find(c => c.key === sort.key);
    if (col) {
      // Empty values always go last, whichever way the column is sorted.
      const full = out.filter(r => !isEmpty(valueOf(col, r)));
      const blank = out.filter(r => isEmpty(valueOf(col, r)));
      out = [...full.sort((a, b) => sort.dir * compare(valueOf(col, a), valueOf(col, b))), ...blank];
    }
    return out;
  }, [rows, columns, filters, sort]);

  // Click: A→Z (or small→big), again: Z→A, third time: back to the original order.
  const clickSort = key => { setSort(s => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null)); setPage(0); };
  const setFilter = (key, value) => { setFilters(f => ({ ...f, [key]: value })); setPage(0); };
  const filtering = Object.values(filters).some(v => v?.trim());

  // Rows refresh on some pages: stay on the same page, unless it no longer exists.
  const pages = Math.max(1, Math.ceil(shown.length / size));
  const current = Math.min(page, pages - 1);
  const pageRows = shown.slice(current * size, (current + 1) * size);
  const go = n => setPage(Math.max(0, Math.min(pages - 1, n)));

  return (
    <div className="scroll">
      <table className={className}>
        <thead>
          <tr>
            {columns.map(c => (
              <th key={c.key} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                {c.sort === false ? c.label : (
                  <button type="button" className="th-sort" onClick={() => clickSort(c.key)} title="Click to sort">
                    {c.label}<span className="arrow">{sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ' ↕'}</span>
                  </button>
                )}
              </th>
            ))}
          </tr>
          <tr className="filters">
            {columns.map(c => (
              <th key={c.key}>
                {c.filter !== false && (
                  <input value={filters[c.key] ?? ''} placeholder="filter" title={FILTER_HELP} aria-label={`Filter ${c.label}`}
                    onChange={e => setFilter(c.key, e.target.value)} />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pageRows.map((r, i) => (
            <tr key={rowKey ? rowKey(r) : current * size + i} className={rowClass?.(r) ?? ''} onClick={onRowClick ? () => onRowClick(r) : undefined}>
              {columns.map(c => (
                <td key={c.key} className={c.className?.(r) ?? ''}>{c.render ? c.render(r) : textOf(c, r)}</td>
              ))}
            </tr>
          ))}
          {shown.length === 0 && (
            <tr><td colSpan={columns.length} className="muted">{rows.length && filtering ? 'No rows match the filters.' : empty}</td></tr>
          )}
        </tbody>
      </table>
      {(filtering || shown.length > PAGE_SIZES[0]) && (
        <div className="pager small muted">
          <span>
            {shown.length ? `${current * size + 1}–${current * size + pageRows.length}` : 0} of {shown.length}
            {filtering && <> (filtered from {rows.length}) · <button type="button" className="link" onClick={() => { setFilters({}); setPage(0); }}>Clear filters</button></>}
          </span>
          {pages > 1 && (
            <span className="pages">
              <button type="button" onClick={() => go(0)} disabled={current === 0} aria-label="First page">«</button>
              <button type="button" onClick={() => go(current - 1)} disabled={current === 0}>‹ Prev</button>
              <span>Page {current + 1} of {pages}</span>
              <button type="button" onClick={() => go(current + 1)} disabled={current >= pages - 1}>Next ›</button>
              <button type="button" onClick={() => go(pages - 1)} disabled={current >= pages - 1} aria-label="Last page">»</button>
            </span>
          )}
          <label>
            Rows per page{' '}
            <select value={size} onChange={e => { setSize(Number(e.target.value)); setPage(0); }}>
              {[...new Set([...PAGE_SIZES, pageSize])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
