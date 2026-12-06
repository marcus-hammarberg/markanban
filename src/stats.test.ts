import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stats, statsExport, type StatsCard } from './stats.ts';

// Day and week buckets follow the local time zone; pin one so the tests mean the same everywhere.
process.env.TZ = 'Europe/Stockholm'; // UTC+1 in November

const NOW = Date.parse('2026-12-01T12:00:00Z');
const cfg = { columns: [], noStatusColumn: 'No status', wip: {} };
type TestCard = StatsCard & { tags: string[] };
const card = (name: string, status: string | null, history: string[], over: Partial<TestCard> = {}): TestCard =>
  ({ name, heading: name, type: null, status, archived: null, created: '2026-11-01T00:00:00Z', history, tags: [], ...over });
const move = (at: string, from: string, to: string) => `${at} m status: ${from} → ${to}`;
const created = (at: string) => `${at} m card: created`;
const run = (cards: StatsCard[], q = {}) => stats(cards, ['todo', 'doing', 'review', 'done'], cfg, NOW, { from: '2026-11-01', to: '2026-12-01', ...q });
const days = (r: ReturnType<typeof stats>) => r.leadTime.points.map((p) => [p.name, p.days]);

test('stats: lead time runs from first start to last finish; skipping the start column still starts', () => {
  const r = run([
    card('plain.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-04T08:00:00Z', 'doing', 'done')]),
    card('skip.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'review'), move('2026-11-03T08:00:00Z', 'review', 'done')]),
    card('rework.md', 'done', [
      move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-03T08:00:00Z', 'doing', 'done'),
      move('2026-11-05T08:00:00Z', 'done', 'doing'), move('2026-11-07T08:00:00Z', 'doing', 'done'),
    ]),
  ], { start: 'doing', end: 'done' });
  assert.deepEqual(days(r), [['skip.md', 1], ['plain.md', 2], ['rework.md', 5]], 'sorted by finish time');
  assert.equal(r.leadTime.points[2].finished, Date.parse('2026-11-07T08:00:00Z'));
  assert.deepEqual(r.warnings, []);
});

test('stats: reopened cards are unfinished; cards finished without a logged move are left out and counted', () => {
  const r = run([
    card('reopened.md', 'doing', [move('2026-11-02T08:00:00Z', 'todo', 'done'), move('2026-11-03T08:00:00Z', 'done', 'doing')]),
    card('by-hand.md', 'done', []),
    card('edited-outside.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing')]), // jumped to done outside the UI
    card('made-in-done.md', 'done', [created('2026-11-02T08:00:00Z')]), // made in the done column in the UI: logged
  ], { start: 'doing', end: 'done' });
  assert.deepEqual(days(r), [['made-in-done.md', 0]]);
  assert.equal(r.excluded, 2);
  assert.deepEqual(r.throughput.map((w) => w.count).reduce((a, b) => a + b), 1);
});

test('stats: reopened counts the cards that finished in the range and are now back before the end column', () => {
  const reopened = (name: string, finished: string) => card(name, 'doing', [move(finished, 'doing', 'done'), move('2026-11-20T08:00:00Z', 'done', 'doing')]);
  const r = run([
    reopened('in-range.md', '2026-11-05T08:00:00Z'),
    reopened('before-range.md', '2026-10-20T08:00:00Z'), // its finish isn't in the range: not counted
    card('never-done.md', 'doing', [move('2026-11-05T08:00:00Z', 'todo', 'doing')]),
    card('redone.md', 'done', [move('2026-11-05T08:00:00Z', 'doing', 'done'), move('2026-11-06T08:00:00Z', 'done', 'doing'), move('2026-11-07T08:00:00Z', 'doing', 'done')]),
  ], { start: 'doing', end: 'done' });
  assert.equal(r.reopened, 1);
  assert.deepEqual(days(r).map(([n]) => n), ['redone.md'], 'finished again: counted once, at the last finish');
});

test('stats: start and end default to the second and last status columns; bad choices warn', () => {
  const cards = [card('a.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-03T08:00:00Z', 'doing', 'done')])];
  let r = run(cards);
  assert.deepEqual([r.start, r.end], ['doing', 'done']);
  assert.deepEqual(r.columns.map((c) => c.label), ['todo', 'doing', 'review', 'done']);

  r = run(cards, { start: 'nope', end: 'done' });
  assert.equal(r.start, 'doing');
  assert.match(r.warnings[0], /nope.*todo, doing, review, done/);

  r = run(cards, { start: 'done', end: 'doing' });
  assert.match(r.warnings[0], /end column must come after the start column/);
  assert.deepEqual([r.leadTime.points, r.throughput, r.wip.days], [[], [], []]);
});

test('stats: percentiles snap to a real value and need 5 finished cards', () => {
  const finished = (n: number) => Array.from({ length: n }, (_, i) => card(`c${i}.md`, 'done', [
    move('2026-11-02T00:00:00Z', 'todo', 'doing'), move(`2026-11-${String(3 + i * 2).padStart(2, '0')}T00:00:00Z`, 'doing', 'done'),
  ]));
  let r = run(finished(4), { start: 'doing', end: 'done' });
  assert.deepEqual([r.leadTime.p50, r.leadTime.p85], [null, null]);
  r = run(finished(5), { start: 'doing', end: 'done' }); // 1, 3, 5, 7, 9 days
  assert.deepEqual([r.leadTime.p50, r.leadTime.p85], [5, 9]); // nearest rank: the ceil(5 × 0.5) = 3rd and ceil(5 × 0.85) = 5th value
});

test('stats: percentiles are nearest-rank, so "85% finished within p85" holds exactly, also when N × p is whole', () => {
  // 20 cards, lead times 1..20 days: 17 of 20 (85%) took 17 days or less. floor(N × p) would give 11 and 18.
  const cards = Array.from({ length: 20 }, (_, i) => card(`c${i}.md`, 'done', [
    move('2026-11-02T00:00:00Z', 'todo', 'doing'), move(`2026-11-${String(3 + i).padStart(2, '0')}T00:00:00Z`, 'doing', 'done'),
  ]));
  const r = run(cards, { start: 'doing', end: 'done' });
  assert.deepEqual([r.leadTime.p50, r.leadTime.p85], [10, 17]); // the 10th and 17th value
});

test('stats: throughput per local Monday week by default, with weeks cut by the range marked partial', () => {
  const r = run([
    // Sunday 23:30 local = Sunday 22:30 UTC: still the week of Monday 2 Nov.
    card('sun.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-08T22:30:00Z', 'doing', 'done')]),
    // Monday 00:30 local = Sunday 23:30 UTC: the next week.
    card('mon.md', 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-08T23:30:00Z', 'doing', 'done')]),
  ], { start: 'doing', end: 'done', from: '2026-11-04', to: '2026-11-18' });
  assert.deepEqual(r.throughput, [
    { period: '2026-11-02', count: 1, partial: true },
    { period: '2026-11-09', count: 1, partial: false },
    { period: '2026-11-16', count: 0, partial: true },
  ]);
});

test('stats: WIP counts each card in the column it was in at the end of each local day', () => {
  const r = run([
    // Into doing 23:30 local on the 10th, on to review 00:30 local on the 11th.
    card('a.md', 'review', [move('2026-11-10T22:30:00Z', 'todo', 'doing'), move('2026-11-10T23:30:00Z', 'doing', 'review')]),
    // Passes through doing within one day: never counted there.
    card('b.md', 'review', [move('2026-11-10T08:00:00Z', 'todo', 'doing'), move('2026-11-10T09:00:00Z', 'doing', 'review')]),
    // Archived on the 11th: gone from that day on.
    card('c.md', 'todo', [`2026-11-11T08:00:00Z m archived: (none) → 2026-11-11T08:00:00Z`], { archived: '2026-11-11T08:00:00Z' }),
  ], { from: '2026-11-10', to: '2026-11-11' });
  assert.deepEqual(r.wip.days, ['2026-11-10', '2026-11-11']);
  const counts = Object.fromEntries(r.wip.columns.map((c) => [c.label, c.counts]));
  assert.deepEqual(counts, { todo: [1, 0], doing: [1, 0], review: [1, 2], done: [0, 0] });
  assert.deepEqual(r.wip.ticked, ['doing', 'review'], 'ticked by default: start column up to, not including, the end column');
});

test('stats: type filter, all types by default and null for cards without a type', () => {
  const done = (name: string, type: string | null) =>
    card(name, 'done', [move('2026-11-02T08:00:00Z', 'todo', 'doing'), move('2026-11-03T08:00:00Z', 'doing', 'done')], { type });
  const cards = [done('bug.md', 'bug'), done('feat.md', 'feature'), done('none.md', null)];
  assert.equal(run(cards).leadTime.points.length, 3);
  assert.deepEqual(run(cards, { type: 'bug' }).leadTime.points.map((p) => p.name), ['bug.md']);
  assert.deepEqual(run(cards, { type: null }).leadTime.points.map((p) => p.name), ['none.md']);
});

test('stats: the range defaults to the last 12 weeks, clipped to the first event; bad dates warn', () => {
  const cards = [card('a.md', 'doing', [move('2026-11-20T08:00:00Z', 'todo', 'doing')], { created: '2026-11-20T08:00:00Z' })];
  let r = stats(cards, ['todo', 'doing'], cfg, NOW, {});
  assert.deepEqual([r.from, r.to], ['2026-11-20', '2026-12-01']);
  const old = [card('a.md', 'doing', [], { created: '2025-01-01T00:00:00Z' })];
  r = stats(old, ['todo', 'doing'], cfg, NOW, {});
  assert.deepEqual([r.from, r.to], ['2026-09-09', '2026-12-01']);
  r = stats(old, ['todo', 'doing'], cfg, NOW, { from: '1 Nov', to: '2026-11-31' });
  assert.deepEqual([r.from, r.to], ['2026-09-09', '2026-12-01']);
  assert.equal(r.warnings.length, 2);
});

test('stats: on a board of two columns the defaults are first and last', () => {
  const r = stats([card('a.md', 'todo', [])], ['todo', 'done'], cfg, NOW, {});
  assert.deepEqual([r.start, r.end, r.warnings], ['todo', 'done', []]);
});

test('stats: an empty board gives empty charts without warnings, even with remembered choices', () => {
  const r = stats([], [], cfg, NOW, { start: 'doing', end: 'done' });
  assert.deepEqual([r.columns, r.warnings, r.leadTime.points], [[], [], []]);
});

test('stats: throughput per day or per month; unknown resolutions fall back to week', () => {
  const done = (name: string, at: string) => card(name, 'done', [move('2026-10-20T08:00:00Z', 'todo', 'doing'), move(at, 'doing', 'done')]);
  // 31 Oct 23:30 local = 22:30 UTC: still October.
  const cards = [done('oct.md', '2026-10-31T22:30:00Z'), done('nov.md', '2026-11-02T08:00:00Z'), done('nov2.md', '2026-11-02T09:00:00Z')];
  const q = { start: 'doing', end: 'done', from: '2026-10-30', to: '2026-11-02' };
  assert.deepEqual(run(cards, { ...q, per: 'day' }).throughput, [
    { period: '2026-10-30', count: 0, partial: false },
    { period: '2026-10-31', count: 1, partial: false },
    { period: '2026-11-01', count: 0, partial: false },
    { period: '2026-11-02', count: 2, partial: false },
  ]);
  assert.deepEqual(run(cards, { ...q, per: 'month' }).throughput, [
    { period: '2026-10-01', count: 1, partial: true },
    { period: '2026-11-01', count: 2, partial: true },
  ]);
  const r = run(cards, { ...q, per: 'fortnight' });
  assert.equal(r.per, 'week');
  assert.match(r.warnings[0], /fortnight.*day, week, month/);
});

test('stats: Card created as start uses card: created, else the created field, never the birthtime', () => {
  const finish = move('2026-11-10T08:00:00Z', 'doing', 'done');
  const r = run([
    card('logged.md', 'done', [created('2026-11-02T08:00:00Z'), move('2026-11-06T08:00:00Z', 'todo', 'doing'), finish]),
    card('field.md', 'done', [move('2026-11-06T08:00:00Z', 'todo', 'doing'), finish], { created: '2026-11-05T08:00:00Z' }),
    card('guess.md', 'done', [move('2026-11-06T08:00:00Z', 'todo', 'doing'), finish], { created: '2026-11-01T08:00:00Z', birthtime: true }),
    // A hand-edited created after the first logged move: the earliest counts.
    card('late.md', 'done', [move('2026-11-04T08:00:00Z', 'todo', 'doing'), finish], { created: '2026-11-09T08:00:00Z' }),
  ], { fromCreated: true, end: 'done' });
  assert.equal(r.fromCreated, true);
  assert.deepEqual(r.leadTime.points.map((p) => [p.name, p.days]), [['logged.md', 8], ['field.md', 5], ['late.md', 6]]);
  assert.deepEqual([r.excluded, r.noCreated], [0, 1], 'no creation time: out of lead time only');
  assert.equal(r.throughput.reduce((sum, p) => sum + p.count, 0), 4, 'throughput depends on the end column only');
  assert.deepEqual(r.wip.ticked, ['todo', 'doing', 'review'], 'every column before the end column');
  assert.deepEqual(r.warnings, []);
});

test('stats: cards left out for having no creation time are counted only when they finished in the range', () => {
  const guess = card('guess.md', 'done', [move('2026-11-06T08:00:00Z', 'todo', 'doing'), move('2026-11-10T08:00:00Z', 'doing', 'done')], { birthtime: true });
  assert.equal(run([guess], { fromCreated: true, end: 'done' }).noCreated, 1);
  assert.equal(run([guess], { fromCreated: true, end: 'done', from: '2026-11-20', to: '2026-12-01' }).noCreated, 0);
});

test('statsExport: a row per logged status change, created row without from_status; archive and unlogged jumps skipped', () => {
  const rows = statsExport([
    card('b.md', 'done', [
      created('2026-11-02T08:00:00Z'), move('2026-11-03T08:00:00Z', 'todo', 'doing'),
      `2026-11-04T08:00:00Z m archived: (none) → 2026-11-04T08:00:00Z`, move('2026-11-05T08:00:00Z', 'doing', 'review'),
    ], { status: 'done', archived: '2026-11-04T08:00:00Z', type: 'bug', tags: ['ui', 'auth'] }), // review → done happened outside the UI
    card('a.md', 'todo', []), // hand-made, never moved: no rows
  ], 'No status');
  assert.deepEqual(rows, [
    { issue_key: 'b', issue_type: 'bug', status: 'todo', event_date: '2026-11-02T08:00:00Z', issue_created: '2026-11-02T08:00:00Z', labels: 'ui, auth' },
    { issue_key: 'b', issue_type: 'bug', status: 'doing', event_date: '2026-11-03T08:00:00Z', from_status: 'todo', issue_created: '2026-11-02T08:00:00Z', labels: 'ui, auth' },
    { issue_key: 'b', issue_type: 'bug', status: 'review', event_date: '2026-11-05T08:00:00Z', from_status: 'doing', issue_created: '2026-11-02T08:00:00Z', labels: 'ui, auth' },
  ]);
});

test('statsExport: lane path kept, no status gets the label, sorted by key; issue_created falls back as in Stats', () => {
  const rows = statsExport([
    // created field, no card: created line: issue_created is the field
    card('lane/z.md', null, [move('2026-11-03T08:00:00Z', '(none)', 'doing')], { created: '2026-11-01T09:00:00Z' }),
    // only a birthtime: issue_created falls back to the first exported row
    card('m.md', 'done', [move('2026-11-06T08:00:00Z', 'doing', 'done')], { created: '2026-10-01T00:00:00Z', birthtime: true }),
    // hand-edited created after the first move: the earliest counts
    card('k.md', 'doing', [move('2026-11-02T08:00:00Z', 'todo', 'doing')], { created: '2026-11-09T00:00:00Z' }),
  ], 'Inbox');
  assert.deepEqual(rows.map((r) => [r.issue_key, r.from_status, r.status, r.issue_created]), [
    ['k', 'todo', 'doing', '2026-11-02T08:00:00Z'],
    ['lane/z', 'Inbox', 'doing', '2026-11-01T09:00:00Z'],
    ['m', 'doing', 'done', '2026-11-06T08:00:00Z'],
  ]);
  assert.ok(!('issue_type' in rows[0]) && !('labels' in rows[0]), 'empty type and tags are left out');
});

test('stats: an end date after today is capped at today with a warning, so no chart shows days that have not happened', () => {
  const cards = [card('a.md', 'doing', [move('2026-11-02T08:00:00Z', 'todo', 'doing')])];
  const r = run(cards, { from: '2026-11-25', to: '2026-12-10', per: 'week' });
  assert.equal(r.to, '2026-12-01');
  assert.equal(r.wip.days.at(-1), '2026-12-01');
  assert.equal(r.throughput.at(-1)?.partial, true, 'this week is cut at today');
  assert.match(r.warnings.join(), /2026-12-10 is after today, using 2026-12-01/);
  const future = run(cards, { from: '2026-12-05', to: '2026-12-10' });
  assert.equal(future.to, '2026-12-01');
  assert.match(future.warnings.join(), /using the last 12 weeks/, 'from after the capped to: the usual fallback');
});
