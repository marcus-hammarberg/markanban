// Stats: lead time, throughput and WIP, computed from the same changelog timelines as Replay.
// Nothing is cached or written: every request rebuilds the dataset from the cards just read.
//
// Days and weeks follow the server's local time zone; changelog timestamps stay UTC.
import { cardTimeline, replay, type ReplayCard, type Step } from './board.ts';

export interface StatsCard extends ReplayCard { heading: string; type: string | null; birthtime?: boolean }

/** The viewer's choices, as sent by the browser. Missing or invalid ones fall back to defaults. */
interface Query {
  fromCreated?: boolean; // start at Card created instead of a column
  start?: string; // column label
  end?: string;
  type?: string | null; // undefined = all types, null = cards without a type
  from?: string; // YYYY-MM-DD, local
  to?: string;
  per?: string; // throughput resolution: day, week or month
}

const DAY = 86_400_000;
const RANGE_DAYS = 12 * 7;
const MIN_FOR_PERCENTILES = 5;

// ---- local calendar days ----

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** Start of a local day, in ms; `add` days later (DST-safe, unlike adding 24 h). */
const dayStart = (day: string, add = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d + add).getTime(); };
const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(dayStart(s)) === s;
const PERIODS = ['day', 'week', 'month'] as const;
type Period = (typeof PERIODS)[number];
/** The first day of the period a local day is in: itself, its Monday, or the 1st of its month. */
function periodOf(day: string, per: Period) {
  if (per === 'day') return day;
  if (per === 'month') return `${day.slice(0, 7)}-01`;
  return dayOf(dayStart(day, -((new Date(dayStart(day)).getDay() + 6) % 7)));
}
/** The first day of the next period. */
function nextPeriod(start: string, per: Period) {
  if (per !== 'month') return dayOf(dayStart(start, per === 'day' ? 1 : 7));
  const d = new Date(dayStart(start));
  return dayOf(new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime());
}

/** Nearest rank: the smallest value with at least p of the cards at or below it ("85% finished within p85 days"). */
const percentile = (sorted: number[], p: number) => sorted[Math.ceil(sorted.length * p) - 1];

/** The step in force at time t (the last one at or before t), or null before the card exists. */
function stepAt(steps: Step[], t: number): Step | null {
  let found: Step | null = null;
  for (const s of steps) { if (s.at > t) break; found = s; }
  return found;
}

export function stats(cards: StatsCard[], current: (string | null)[], config: { columns: string[]; noStatusColumn: string; wip: Record<string, number> }, now: number, q: Query) {
  const warnings: string[] = [];
  const timelines = new Map(cards.map((c) => [c.name, cardTimeline(c, now)]));
  const { start: firstEvent, columns: all } = replay(cards, current, config, now);
  const columns = all.map(({ key, label }) => ({ key, label }));
  const labels = columns.map((c) => c.label);
  const statusLabels = columns.filter((c) => c.key !== null).map((c) => c.label);

  // Start and end columns: by label, as shown on the board. Default: second (first on a board of
  // two) and last status column.
  const pick = (which: string, wanted: string | undefined, fallback: string | undefined) => {
    if (!labels.length) return undefined; // empty board: nothing to choose, nothing to warn about
    if (wanted === undefined || labels.includes(wanted)) return wanted ?? fallback;
    warnings.push(`${which} column "${wanted}" doesn't exist, using ${fallback}. Columns: ${labels.join(', ')}`);
    return fallback;
  };
  const fromCreated = q.fromCreated === true;
  const start = fromCreated ? undefined : pick('start', q.start, statusLabels[statusLabels.length > 2 ? 1 : 0] ?? labels[0]);
  const end = pick('end', q.end, statusLabels.at(-1) ?? labels.at(-1));

  // Date range: local days, default the last 12 weeks, clipped to the first event.
  const today = dayOf(now);
  const defaultFrom = [dayOf(dayStart(today, 1 - RANGE_DAYS)), dayOf(firstEvent)].sort().at(-1)!;
  const date = (which: string, wanted: string | undefined, fallback: string) => {
    if (wanted === undefined || isDay(wanted)) return wanted ?? fallback;
    warnings.push(`${which} date "${wanted}" isn't a date like 2026-11-30, using ${fallback}`);
    return fallback;
  };
  let from = date('from', q.from, defaultFrom);
  let to = date('to', q.to, today);
  if (to > today) {
    warnings.push(`to date ${to} is after today, using ${today}`); // the future has no WIP or throughput yet
    to = today;
  }
  if (from > to) {
    warnings.push(`from date ${from} is after to date ${to}, using the last 12 weeks`);
    [from, to] = [defaultFrom, today];
  }

  let per: Period = 'week';
  if (q.per !== undefined) {
    if ((PERIODS as readonly string[]).includes(q.per)) per = q.per as Period;
    else warnings.push(`throughput per "${q.per}" isn't one of ${PERIODS.join(', ')}, using week`);
  }

  const s = fromCreated ? 0 : start === undefined ? -1 : labels.indexOf(start);
  const e = end === undefined ? -1 : labels.indexOf(end);
  const result = {
    columns, start, end, fromCreated, from, to, per, warnings, excluded: 0, noCreated: 0, reopened: 0,
    leadTime: { points: [] as { name: string; heading: string; finished: number; days: number }[], p50: null as number | null, p85: null as number | null },
    throughput: [] as { period: string; count: number; partial: boolean }[], // period = its first day
    wip: { days: [] as string[], columns: [] as { label: string; counts: number[] }[], ticked: [] as string[] },
  };
  if (s < 0 || e < 0 || (!fromCreated && e <= s)) {
    if (s >= 0 && e >= 0) warnings.push(`The end column must come after the start column (${labels.join(', ')})`);
    return result;
  }

  const rank = new Map(columns.map((c, i) => [c.key, i]));
  const chosen = cards.filter((c) => q.type === undefined || c.type === q.type);
  const rangeStart = dayStart(from);
  const rangeEnd = dayStart(to, 1);

  // Lead time and throughput: only moves the changelog vouches for.
  // days is null when the start is unknown (Card created without a creation time): such a card still
  // counts in throughput, which depends on the end column only.
  const finished: { card: StatsCard; at: number; days: number | null }[] = [];
  for (const card of chosen) {
    const { steps, logged } = timelines.get(card.name)!;
    const r = (step: Step) => rank.get(step.status)!;
    const finishes = steps.filter((st, i) => logged[i] && r(st) >= e && (i === 0 || r(steps[i - 1]) < e));
    if (r(steps.at(-1)!) < e) {
      // Not finished now. Done means done: a reopened card leaves past throughput, and the dashboard says so.
      if (finishes.some((f) => f.at >= rangeStart && f.at < rangeEnd)) result.reopened++;
      continue;
    }
    // Card created: the card: created line or the created field (then steps[0] is the earliest of it
    // and the first logged move), never the birthtime.
    const created = logged[0] || !card.birthtime ? steps[0] : undefined;
    const started = fromCreated ? created : steps.find((st, i) => logged[i] && r(st) >= s);
    const last = finishes.at(-1);
    if (!last) { result.excluded++; continue; }
    finished.push({ card, at: last.at, days: started ? Math.round(((last.at - started.at) / DAY) * 10) / 10 : null });
  }
  const inRange = finished.filter((f) => f.at >= rangeStart && f.at < rangeEnd).sort((a, b) => a.at - b.at);
  const measured = inRange.flatMap((f) => (f.days === null ? [] : [{ ...f, days: f.days }]));
  // No start only happens from Card created (a logged finish always has a start); counted like the dots: finished in range.
  result.noCreated = inRange.length - measured.length;
  result.leadTime.points = measured.map((f) => ({ name: f.card.name, heading: f.card.heading, finished: f.at, days: f.days }));
  if (measured.length >= MIN_FOR_PERCENTILES) {
    const sorted = measured.map((f) => f.days).sort((a, b) => a - b);
    result.leadTime.p50 = percentile(sorted, 0.5);
    result.leadTime.p85 = percentile(sorted, 0.85);
  }

  for (let period = periodOf(from, per); period <= to; period = nextPeriod(period, per)) {
    const periodStart = dayStart(period);
    const periodEnd = dayStart(nextPeriod(period, per));
    const count = inRange.filter((f) => f.at >= periodStart && f.at < periodEnd).length;
    result.throughput.push({ period, count, partial: periodStart < rangeStart || periodEnd > rangeEnd });
  }

  // WIP: every card (logged or not) in the column it was in at the end of each local day.
  for (let day = from; day <= to; day = dayOf(dayStart(day, 1))) result.wip.days.push(day);
  const counts = columns.map(() => result.wip.days.map(() => 0));
  result.wip.days.forEach((day, d) => {
    const t = Math.min(dayStart(day, 1) - 1, now);
    for (const card of chosen) {
      const step = stepAt(timelines.get(card.name)!.steps, t);
      if (step && !step.archived) counts[rank.get(step.status)!][d]++;
    }
  });
  result.wip.columns = columns.map((c, i) => ({ label: c.label, counts: counts[i] }));
  result.wip.ticked = labels.slice(s, e);
  return result;
}

/** A Statsinator import row. Optional fields are left out, not null. */
interface ExportRow { issue_key: string; issue_type?: string; status: string; event_date: string; from_status?: string; issue_created: string; labels?: string }

/**
 * Stats export: one row per logged status change (and `card: created`), for every card. Archive
 * changes and the unlogged jump to a card's current state are skipped. Sorted by key, then date.
 */
export function statsExport(cards: (StatsCard & { tags: string[] })[], noStatusColumn: string): ExportRow[] {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z'); // as the changelog writes it
  const label = (s: string | null) => s || noStatusColumn;
  const sorted = [...cards].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sorted.flatMap((card) => {
    const { steps, logged } = cardTimeline(card, Date.now());
    const events = steps.flatMap((st, i): { at: number; status: string; from_status?: string }[] => {
      if (!logged[i]) return [];
      if (i === 0) return [{ at: st.at, status: label(st.status) }];
      if (st.status === steps[i - 1].status) return []; // archive change
      return [{ at: st.at, status: label(st.status), from_status: label(steps[i - 1].status) }];
    });
    if (!events.length) return [];
    // Card created, as in stats(): never the birthtime; else the first exported row.
    const created = iso(logged[0] || !card.birthtime ? steps[0].at : events[0].at);
    const labels = card.tags.join(', ');
    return events.map(({ at, status, from_status }) => ({
      issue_key: card.name.replace(/\.md$/, ''),
      ...(card.type ? { issue_type: card.type } : {}),
      status,
      event_date: iso(at),
      ...(from_status ? { from_status } : {}),
      issue_created: created,
      ...(labels ? { labels } : {}),
    }));
  });
}
