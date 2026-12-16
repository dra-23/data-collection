// SPEDtrack — partial interval logic: the day's intervals, fractions,
// trends, time-of-day patterns, and the merge rules for saving a sheet that
// more than one person may be marking.
//
// Pure functions only: no DOM, no Supabase, no student data held here.
// Loaded by track.html and progress.html as a plain <script>
// (window.IntervalTrack) and by the Node tests via require(). Everything
// returned is plain text — callers must escape it before inserting into HTML.
//
// Shapes:
//   column: { id, name, definition, yes: 'concern' | 'success', archived }
//   day:    { id, rev, date: 'YYYY-MM-DD', start: 'HH:MM', end: 'HH:MM',
//             interval, marks, incident: true|false|null, notes }
//   marks:  { 'HH:MM': { a: activity, na: bool, v: { [columnId]: 'Y'|'N' } } }
//   op:     unsaved edits to one sheet — { cells: { 'HH:MM': { a?, na?,
//             v?: { [columnId]: value | null } } }, f: { incident?, notes?,
//             start?, end? } }; null clears a mark.
(function (root) {
  'use strict';

  const INTERVAL = 15;
  const pad = n => String(n).padStart(2, '0');
  const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const toKey = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const h12 = m => `${((Math.floor(m / 60) + 11) % 12) + 1}:${pad(m % 60)}`;

  // Interval start times from start up to (not including) end.
  function slotKeys(start, end, interval = INTERVAL) {
    const out = [];
    for (let m = toMin(start), e = toMin(end); m < e; m += interval) out.push(toKey(m));
    return out;
  }
  // "7:45–7:59", as on the paper form.
  function slotLabel(key, interval = INTERVAL, dash = '–') {
    const m = toMin(key);
    return `${h12(m)}${dash}${h12(m + interval - 1)}`;
  }
  const clock = key => `${h12(toMin(key))} ${toMin(key) >= 720 ? 'PM' : 'AM'}`;

  const isMarked = mark => !!mark && (!!mark.na || Object.keys(mark.v || {}).length > 0);

  // The sheet's rows: its own hours, plus any interval outside them that
  // was marked before the hours were changed.
  function daySlots(day) {
    const set = new Set(slotKeys(day.start, day.end, day.interval));
    for (const k of Object.keys(day.marks || {})) if (isMarked(day.marks[k])) set.add(k);
    return [...set].sort();
  }

  // 'Y' | 'N' | 'NA' | '' (blank). A row marked N/A counts as N/A for every
  // column but keeps what was marked underneath, so un-marking restores it.
  // (Single cells could briefly be marked 'NA'; those read as blank.)
  function cell(mark, colId) {
    if (!mark) return '';
    if (mark.na) return 'NA';
    const v = mark.v && mark.v[colId];
    return v === 'Y' || v === 'N' ? v : '';
  }

  // Counts for one column on one sheet.
  function tally(day, colId) {
    const t = { y: 0, n: 0, na: 0, blank: 0 };
    for (const k of daySlots(day)) {
      const v = cell(day.marks[k], colId);
      if (v === 'Y') t.y++; else if (v === 'N') t.n++; else if (v === 'NA') t.na++; else t.blank++;
    }
    t.scored = t.y + t.n; // the fraction's denominator: intervals minus N/A (and blanks)
    t.pct = pct(t.y, t.scored);
    return t;
  }
  const pct = (y, scored) => (scored ? (y / scored) * 100 : null);

  // Columns to show for a sheet: the active ones, plus removed ones that
  // have marks that day.
  function columnsFor(columns, day) {
    const used = new Set();
    for (const m of Object.values((day && day.marks) || {})) Object.keys(m.v || {}).forEach(c => used.add(c));
    return columns.filter(c => !c.archived || used.has(c.id));
  }

  // ── Saving ───────────────────────────────────────────────────────────
  // Edits are kept per cell and replayed onto the latest saved sheet.
  function mergeOp(older, newer) {
    const out = { ...older, ...newer, cells: {}, f: { ...((older && older.f) || {}), ...((newer && newer.f) || {}) } };
    for (const src of [older, newer]) {
      for (const [k, c] of Object.entries((src && src.cells) || {})) {
        const prev = out.cells[k] || {};
        out.cells[k] = { ...prev, ...c };
        if (prev.v || c.v) out.cells[k].v = { ...(prev.v || {}), ...(c.v || {}) };
      }
    }
    return out;
  }
  function applyOp(day, op) {
    if (!op) return day;
    const marks = { ...day.marks };
    for (const [k, c] of Object.entries(op.cells || {})) {
      const m = { ...(marks[k] || {}) };
      if ('a' in c) { if (c.a) m.a = c.a; else delete m.a; }
      if ('na' in c) { if (c.na) m.na = true; else delete m.na; }
      if (c.v) {
        const v = { ...(m.v || {}) };
        for (const [col, val] of Object.entries(c.v)) { if (val) v[col] = val; else delete v[col]; }
        if (Object.keys(v).length) m.v = v; else delete m.v;
      }
      if (Object.keys(m).length) marks[k] = m; else delete marks[k];
    }
    return { ...day, ...(op.f || {}), marks };
  }

  // ── Trends ───────────────────────────────────────────────────────────
  function mondayOf(date) {
    const d = new Date(date + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  const inRange = (days, start, end) => days.filter(d => (!start || d.date >= start) && (!end || d.date <= end));

  // One column over a date range. Fractions are pooled: every scored
  // interval counts once, so a half day doesn't weigh as much as a full one.
  // Days with nothing scored (absent, all N/A) aren't counted as days.
  function summarize(days, colId, { start, end } = {}) {
    let y = 0, scored = 0, n = 0;
    for (const d of inRange(days, start, end)) {
      const t = tally(d, colId);
      if (!t.scored) continue;
      y += t.y; scored += t.scored; n++;
    }
    return { y, scored, days: n, pct: pct(y, scored) };
  }

  // [{ key, y, scored, days, pct }] in date order. by: 'day' | 'week' |
  // 'period' (periods: [{ key, start, end }], e.g. the School Calendar's quarters).
  function series(days, colId, by, { start, end, periods = [] } = {}) {
    const keyOf = by === 'week' ? d => mondayOf(d.date)
      : by === 'period' ? d => (periods.find(p => d.date >= p.start && d.date <= p.end) || {}).key
      : d => d.date;
    const groups = new Map();
    for (const d of inRange(days, start, end).slice().sort((a, b) => a.date.localeCompare(b.date))) {
      const t = tally(d, colId), k = keyOf(d);
      if (!t.scored || !k) continue;
      const g = groups.get(k) || { key: k, y: 0, scored: 0, days: 0 };
      g.y += t.y; g.scored += t.scored; g.days++;
      groups.set(k, g);
    }
    return [...groups.values()].map(g => ({ ...g, pct: pct(g.y, g.scored) }));
  }

  // Which times of day: [{ key: 'HH:MM', y, scored, pct }]
  function byTime(days, colId, range = {}) {
    return tallyBy(days, colId, range, k => k).sort((a, b) => a.key.localeCompare(b.key));
  }
  // Which activities, highest rate first. Spelling is matched ignoring case
  // and spacing; the first spelling seen is the one shown.
  function byActivity(days, colId, range = {}) {
    const names = new Map();
    const rows = tallyBy(days, colId, range, (k, mark) => {
      const name = (mark.a || '').trim().replace(/\s+/g, ' '), id = name.toLowerCase();
      if (!names.has(id)) names.set(id, name);
      return id;
    });
    return rows.map(r => ({ ...r, name: names.get(r.key) }))
      .sort((a, b) => b.pct - a.pct || b.scored - a.scored || a.name.localeCompare(b.name));
  }
  function tallyBy(days, colId, { start, end }, keyFn) {
    const groups = new Map();
    for (const d of inRange(days, start, end)) {
      for (const k of daySlots(d)) {
        const mark = d.marks[k], v = cell(mark, colId);
        if (v !== 'Y' && v !== 'N') continue;
        const key = keyFn(k, mark);
        const g = groups.get(key) || { key, y: 0, scored: 0 };
        g.scored++; if (v === 'Y') g.y++;
        groups.set(key, g);
      }
    }
    return [...groups.values()].map(g => ({ ...g, pct: pct(g.y, g.scored) }));
  }

  // Fewer scored intervals than this is too few to call a pattern.
  const MIN_PATTERN = 5;

  // Plain-text summary for SPEDreport (straight quotes and hyphens so it
  // pastes cleanly). prev: { label, pct } or null. Null when nothing scored.
  function draftSummary({ column, days, start, end, periodLabel, prev = null }) {
    const s = summarize(days, column.id, { start, end });
    if (!s.scored) return null;
    const name = column.name.trim().replace(/[?:\s]+$/, '');
    const r = x => `${Math.round(x)}%`;
    const parts = [`During ${periodLabel}, ${name} was recorded in ${s.y} of ${s.scored} observed ${INTERVAL}-minute interval${s.scored !== 1 ? 's' : ''} (${r(s.pct)}) across ${s.days} day${s.days !== 1 ? 's' : ''} of partial interval data collection.`];
    if (prev && prev.pct !== null && prev.pct !== undefined) {
      const a = r(s.pct), b = r(prev.pct);
      parts.push(a === b ? `This is unchanged from ${prev.label}.` : `This is ${s.pct > prev.pct ? 'up' : 'down'} from ${b} in ${prev.label}.`);
    }
    if (column.yes !== 'success' && s.y) {
      // Named only when it stands out: several marks, and well above the overall rate.
      const act = byActivity(days, column.id, { start, end }).find(a => a.name && a.y >= 3 && a.scored >= MIN_PATTERN);
      if (act && act.pct >= s.pct * 1.25) parts.push(`The highest rate was during ${act.name} (${act.y} of ${act.scored} intervals, ${r(act.pct)}).`);
    }
    return { text: parts.join(' '), y: s.y, scored: s.scored, days: s.days, pct: s.pct };
  }

  const api = {
    INTERVAL, MIN_PATTERN, toMin, toKey, slotKeys, slotLabel, clock, daySlots, cell, tally, columnsFor,
    mergeOp, applyOp, mondayOf, summarize, series, byTime, byActivity, draftSummary,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IntervalTrack = api;
})(typeof window !== 'undefined' ? window : globalThis);
