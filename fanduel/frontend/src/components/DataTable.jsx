import { useMemo, useState } from 'react';
// The same table as the BetBurger tool's (frontend/src/DataTable.jsx); keep the two copies alike.

// A table with pages, sorting and searching.
//   - Click a column name to sort by it (again: reverse, third time: back to the original order).
//   - The search box above the table looks in every column; the box under a column name looks in that column only.
//   - The bar above and below the table always says which rows are shown, e.g. "Showing 1–25 of 47 rows".
//
// columns: [{ key, label,
//   value?:  row => value used for sorting and number filters (default row[key]),
//   text?:   row => text searched by the filters (default: the value as text),
//   render?: row => cell content (default: the text),
//   sort?: false, filter?: false, className?: row => string }]
// Other props: rowKey, onRowClick, rowClass, empty (text when there are no rows), className (on <table>),
//   pageSize, initialSort ({ key, dir: 1 | -1 }), noun (what a row is, e.g. "users"; default "rows"),
//   toolbar (page controls shown at the start of the bar above the table).
//
// Column filter boxes: text = "contains", any case. On number columns also >5, <5, >=5, <=5, =5.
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

// Page buttons to show: the first, the last, and two on each side of the current one (null = a gap).
function pageList(current, pages) {
  const want = new Set([0, pages - 1, current - 2, current - 1, current, current + 1, current + 2]);
  const list = [...want].filter(n => n >= 0 && n < pages).sort((a, b) => a - b);
  return list.flatMap((n, i) => (i > 0 && n - list[i - 1] > 1 ? [null, n] : [n]));
}

export default function DataTable({
  rows, columns, rowKey, onRowClick, rowClass, empty = 'Nothing here yet.', className, pageSize = 25,
  initialSort = null, noun = 'rows', toolbar = null,
}) {
  const [sort, setSort] = useState(initialSort);
  const [filters, setFilters] = useState({});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(pageSize);

  const shown = useMemo(() => {
    const active = columns.filter(c => c.filter !== false && filters[c.key]?.trim());
    const q = search.trim().toLowerCase();
    let out = rows;
    if (active.length) out = out.filter(r => active.every(c => matches(c, r, filters[c.key])));
    if (q) out = out.filter(r => columns.some(c => c.filter !== false && textOf(c, r).toLowerCase().includes(q)));
    const col = sort && columns.find(c => c.key === sort.key);
    if (col) {
      // Empty values always go last, whichever way the column is sorted.
      const full = out.filter(r => !isEmpty(valueOf(col, r)));
      const blank = out.filter(r => isEmpty(valueOf(col, r)));
      out = [...full.sort((a, b) => sort.dir * compare(valueOf(col, a), valueOf(col, b))), ...blank];
    }
    return out;
  }, [rows, columns, filters, search, sort]);

  const clickSort = key => { setSort(s => (s?.key !== key ? { key, dir: 1 } : s.dir === 1 ? { key, dir: -1 } : null)); setPage(0); };
  const setFilter = (key, value) => { setFilters(f => ({ ...f, [key]: value })); setPage(0); };
  const clearAll = () => { setFilters({}); setSearch(''); setPage(0); };
  const filtering = Boolean(search.trim()) || Object.values(filters).some(v => v?.trim());

  // Rows refresh on some pages: stay on the same page, unless it no longer exists.
  const pages = Math.max(1, Math.ceil(shown.length / size));
  const current = Math.min(page, pages - 1);
  const pageRows = shown.slice(current * size, (current + 1) * size);
  const go = n => setPage(Math.max(0, Math.min(pages - 1, n)));

  const count = (
    <span className="dt-count">
      {shown.length
        ? <>Showing <b>{current * size + 1}–{current * size + pageRows.length}</b> of <b>{shown.length.toLocaleString('en-US')}</b> {noun}</>
        : <>No {noun} to show</>}
      {filtering && <> (filtered from {rows.length.toLocaleString('en-US')}) · <button type="button" className="link" onClick={clearAll}>Clear search</button></>}
    </span>
  );

  return (
    <div className="dt">
      <div className="dt-bar">
        {toolbar}
        <input className="dt-search" type="search" value={search} placeholder="Search all columns" aria-label="Search all columns"
          onChange={e => { setSearch(e.target.value); setPage(0); }} />
        {count}
      </div>
      <div className="dt-scroll">
        <table className={className}>
          <thead>
            <tr>
              {columns.map(c => (
                <th key={c.key} aria-sort={sort?.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                  {c.sort === false ? c.label : (
                    <button type="button" className="th-sort" onClick={() => clickSort(c.key)} title="Click to sort">
                      {c.label}<span className="arrow">{sort?.key === c.key ? (sort.dir === 1 ? '▲' : '▼') : '↕'}</span>
                    </button>
                  )}
                </th>
              ))}
            </tr>
            <tr className="filters">
              {columns.map(c => (
                <th key={c.key}>
                  {c.filter !== false && (
                    <input value={filters[c.key] ?? ''} placeholder="Filter" title={FILTER_HELP} aria-label={`Filter ${c.label}`}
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
              <tr><td colSpan={columns.length} className="dt-empty">{rows.length && filtering ? 'No rows match the search.' : empty}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="dt-foot">
        {count}
        <span className="dt-pages">
          <button type="button" onClick={() => go(current - 1)} disabled={current === 0} aria-label="Previous page">‹ Prev</button>
          {pageList(current, pages).map((n, i) => (n == null
            ? <span key={`gap${i}`} className="dt-gap">…</span>
            : <button key={n} type="button" className={n === current ? 'dt-page active' : 'dt-page'} onClick={() => go(n)}
                aria-current={n === current ? 'page' : undefined}>{n + 1}</button>))}
          <button type="button" onClick={() => go(current + 1)} disabled={current >= pages - 1} aria-label="Next page">Next ›</button>
        </span>
        <label className="dt-size">
          Rows per page
          <select value={size} onChange={e => { setSize(Number(e.target.value)); setPage(0); }}>
            {[...new Set([...PAGE_SIZES, pageSize])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}
