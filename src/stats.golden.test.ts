// Golden stats: cards and expected results worked out by hand from SPEC.md (see each case's `why`).
// A mismatch means the code or the SPEC is wrong; change an expected value only with a new hand derivation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stats, statsExport } from './stats.ts';

const golden = JSON.parse(readFileSync(new URL('./stats.golden.json', import.meta.url), 'utf8'));
process.env.TZ = golden.tz;
const now = Date.parse(golden.now);
const config = { columns: golden.columns, noStatusColumn: golden.noStatusColumn, wip: {} };

for (const c of golden.cases) {
  test(`golden stats ${c.title}`, () => {
    const r = stats(golden.cards, golden.columns, config, now, c.query);
    const x = c.expected;
    assert.deepEqual(r.leadTime.points.map((p) => ({ name: p.name, days: p.days })), x.leadTime, 'lead time points, in finish order');
    assert.deepEqual([r.leadTime.p50, r.leadTime.p85], [x.p50, x.p85], 'p50, p85');
    assert.deepEqual(r.throughput, x.throughput, 'throughput');
    assert.deepEqual([r.excluded, r.noCreated, r.reopened], [x.excluded, x.noCreated, x.reopened], 'excluded, noCreated, reopened');
    assert.equal(r.warnings.length, x.warnings, `warnings: ${r.warnings.join(' | ')}`);
    if (x.wip) {
      assert.deepEqual(r.wip.days, x.wip.days, 'WIP days');
      for (const [label, counts] of Object.entries(x.wip.columns)) {
        assert.deepEqual(r.wip.columns.find((col) => col.label === label)?.counts, counts, `WIP ${label}`);
      }
    }
  });
}

test('golden stats export', () => {
  assert.deepEqual(statsExport(golden.cards, golden.noStatusColumn), golden.export.rows);
});
