// Run with: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const IT = require('../interval-track.js');

const A = 'colA', B = 'colB';
const day = (date, marks, extra = {}) => ({ id: 'x', rev: 1, date, start: '08:00', end: '09:00', interval: 15, incident: null, notes: '', marks, ...extra });
const m = (a, va, vb) => ({ a, v: { ...(va ? { [A]: va } : {}), ...(vb ? { [B]: vb } : {}) } });

test('the paper form\'s school day is 26 intervals, 7:45 to 2:14', () => {
  const k = IT.slotKeys('07:45', '14:15');
  assert.equal(k.length, 26);
  assert.equal(IT.slotLabel(k[0]), '7:45–7:59');
  assert.equal(IT.slotLabel('12:45'), '12:45–12:59');
  assert.equal(IT.slotLabel('13:00'), '1:00–1:14');
  assert.equal(IT.slotLabel(k[25]), '2:00–2:14');
});

test('fraction is Yes over marked intervals; N/A rows and blanks don\'t count', () => {
  const d = day('2026-12-01', {
    '08:00': { na: true, v: { [A]: 'Y' } }, // row N/A wins over an earlier mark
    '08:15': m('Math', 'Y', 'NA'), // a cell N/A from before they were removed reads as blank
    '08:30': m('Math', 'N', 'Y'),
    '08:45': m('Math', 'Y'),
  });
  assert.deepEqual(IT.tally(d, A), { y: 2, n: 1, na: 1, blank: 0, scored: 3, pct: (2 / 3) * 100 });
  assert.deepEqual(IT.tally(d, B), { y: 1, n: 0, na: 1, blank: 2, scored: 1, pct: 100 });
});

test('marks outside the sheet\'s hours are still shown and counted', () => {
  const d = day('2026-12-01', { '09:30': m('Art', 'Y'), '10:00': { a: 'Lunch' } });
  assert.deepEqual(IT.daySlots(d), ['08:00', '08:15', '08:30', '08:45', '09:30']);
});

test('removed columns show only on days that used them', () => {
  const cols = [{ id: A }, { id: B, archived: true }];
  assert.deepEqual(IT.columnsFor(cols, day('2026-12-01', { '08:00': m('', 'Y') })).map(c => c.id), [A]);
  assert.deepEqual(IT.columnsFor(cols, day('2026-12-01', { '08:00': m('', '', 'N') })).map(c => c.id), [A, B]);
});

test('applyOp sets, clears and leaves the original untouched', () => {
  const d = day('2026-12-01', { '08:00': m('Arrival', 'Y', 'N') });
  const before = JSON.stringify(d);
  const out = IT.applyOp(d, { cells: { '08:00': { v: { [A]: null } }, '08:15': { na: true } }, f: { notes: 'hi' } });
  assert.deepEqual(out.marks, { '08:00': { a: 'Arrival', v: { [B]: 'N' } }, '08:15': { na: true } });
  assert.equal(out.notes, 'hi');
  assert.equal(JSON.stringify(d), before);
  assert.equal(IT.applyOp(out, { cells: { '08:15': { na: false } } }).marks['08:15'], undefined);
});

test('two people marking different cells of one sheet both keep their marks', () => {
  const base = day('2026-12-01', {});
  const one = { cells: { '08:00': { v: { [A]: 'Y' } } } }, two = { cells: { '08:00': { v: { [B]: 'N' } }, '08:15': { v: { [A]: 'N' } } } };
  const out = IT.applyOp(IT.applyOp(base, one), two);
  assert.deepEqual(out.marks, { '08:00': { v: { [A]: 'Y', [B]: 'N' } }, '08:15': { v: { [A]: 'N' } } });
});

test('mergeOp: newer edits win, others are kept', () => {
  const older = { sid: 's', cells: { '08:00': { a: 'Math', v: { [A]: 'Y', [B]: 'Y' } } }, f: { notes: 'old', incident: true } };
  const newer = { cells: { '08:00': { v: { [A]: null } }, '08:15': { na: true } }, f: { notes: 'new' } };
  assert.deepEqual(IT.mergeOp(older, newer), {
    sid: 's', cells: { '08:00': { a: 'Math', v: { [A]: null, [B]: 'Y' } }, '08:15': { na: true } }, f: { notes: 'new', incident: true },
  });
});

const DAYS = [
  day('2026-12-01', { '08:00': m('Math', 'Y'), '08:15': m('math ', 'Y'), '08:30': m('Art', 'N'), '08:45': m('Art', 'N') }), // Tue 2/4
  day('2026-12-03', { '08:00': m('Math', 'N'), '08:15': m('Math', 'Y') }),                                              // Thu 1/2
  day('2026-12-04', { '08:00': { na: true }, '08:15': { na: true }, '08:30': { na: true }, '08:45': { na: true } }),    // absent
  day('2026-12-08', { '08:00': m('Math', 'N'), '08:15': m('', 'N') }),                                                  // Tue 0/2
];

test('summaries pool intervals and skip days with nothing scored', () => {
  assert.deepEqual(IT.summarize(DAYS, A), { y: 3, scored: 8, days: 3, pct: 37.5 });
  assert.deepEqual(IT.summarize(DAYS, A, { start: '2026-12-02', end: '2026-12-07' }), { y: 1, scored: 2, days: 1, pct: 50 });
  assert.equal(IT.summarize([], A).pct, null);
});

test('filling in or leaving blank other cells never changes a fraction', () => {
  const some = day('2026-12-01', { '08:00': m('Math', 'Y'), '08:15': m('Math', 'N') });
  const withBlanks = day('2026-12-01', { ...some.marks, '08:30': m('Lunch'), '08:45': m('Lunch', '', 'Y') });
  assert.deepEqual(IT.summarize([withBlanks], A), IT.summarize([some], A));
  assert.deepEqual(IT.byActivity([withBlanks], A), IT.byActivity([some], A));
});

test('series by day, week and school-calendar period', () => {
  assert.deepEqual(IT.series(DAYS, A, 'day').map(p => [p.key, p.pct]), [['2026-12-01', 50], ['2026-12-03', 50], ['2026-12-08', 0]]);
  assert.deepEqual(IT.series(DAYS, A, 'week').map(p => [p.key, p.y, p.scored, p.days]), [['2026-11-30', 3, 6, 2], ['2026-12-07', 0, 2, 1]]);
  const periods = [{ key: 'Q1', start: '2026-11-01', end: '2026-12-02' }];
  assert.deepEqual(IT.series(DAYS, A, 'period', { periods }).map(p => [p.key, p.scored]), [['Q1', 4]]);
});

test('time-of-day and activity patterns', () => {
  assert.deepEqual(IT.byTime(DAYS, A).map(r => [r.key, r.y, r.scored]), [['08:00', 1, 3], ['08:15', 2, 3], ['08:30', 0, 1], ['08:45', 0, 1]]);
  assert.deepEqual(IT.byActivity(DAYS, A).map(r => [r.name, r.y, r.scored]), [['Math', 3, 5], ['Art', 0, 2], ['', 0, 1]]);
});

test('SPEDreport names an activity only when it stands out', () => {
  const days = [day('2026-12-01', { '08:00': m('Math', 'Y'), '08:15': m('Math', 'Y'), '08:30': m('Math', 'N'), '08:45': m('Math', 'N'), '09:00': m('Math', 'N'), '09:15': m('Art', 'N'), '09:30': m('Art', 'N') }, { end: '09:45' })];
  assert.doesNotMatch(IT.draftSummary({ column: { id: A, name: 'Elopement', yes: 'concern' }, days, periodLabel: 'Quarter 2' }).text, /highest rate/);
});

test('SPEDreport summary text', () => {
  const column = { id: A, name: 'Disruptive Behavior: ', yes: 'concern' };
  const out = IT.draftSummary({ column, days: DAYS, periodLabel: 'Quarter 2', prev: { label: 'Quarter 1', pct: 52 } });
  assert.equal(out.text, 'During Quarter 2, Disruptive Behavior was recorded in 3 of 8 observed 15-minute intervals (38%) across 3 days of partial interval data collection. This is down from 52% in Quarter 1. The highest rate was during Math (3 of 5 intervals, 60%).');
  assert.match(out.text, /^[\x20-\x7e]*$/);
  assert.equal(IT.draftSummary({ column, days: [DAYS[2]], periodLabel: 'Quarter 2' }), null);
});
