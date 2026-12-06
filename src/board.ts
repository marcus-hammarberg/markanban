// Board-level rules: column ordering, type colors and the optional .markanban.yml file.
//
// Config problems never break the board: the broken part is skipped, the default is used,
// and a warning (with valid values) is returned for the UI to show.
import { parseDocument } from 'yaml';

export const CONFIG_FILE = '.markanban.yml';
const COMMON = ['backlog', 'todo', 'ready', 'doing', 'in progress', 'review', 'done'];

// Color names, not hex: each theme defines its own shade (--type-<name>) so colors fit light/dark/etc.
const PALETTE = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'grey'] as const;
export type Color = (typeof PALETTE)[number];

const BUILT_IN: Record<string, Color> = {
  bug: 'red', defect: 'red', incident: 'red',
  epic: 'orange',
  spike: 'yellow', research: 'yellow',
  feature: 'green', story: 'green',
  improvement: 'blue', enhancement: 'blue',
  docs: 'teal', documentation: 'teal',
  design: 'purple',
  task: 'grey', chore: 'grey',
};

export interface Config {
  columns: string[];
  noStatusColumn: string;
  types: Record<string, Color>;
  /** WIP limit per column, keyed by the lowercased, trimmed column label. */
  wip: Record<string, number>;
  warnings: string[];
}

const norm = (t: string) => t.trim().toLowerCase();
const isColor = (c: string): c is Color => (PALETTE as readonly string[]).includes(c);

export function parseConfig(text: string): Config {
  const config: Config = { columns: [], noStatusColumn: 'No status', types: {}, wip: {}, warnings: [] };
  const warn = (msg: string) => config.warnings.push(`${CONFIG_FILE}: ${msg}`);

  const doc = parseDocument(text);
  if (doc.errors.length) {
    warn(`not valid YAML, using defaults (${doc.errors[0].message.split('\n')[0]})`);
    return config;
  }
  const raw = doc.toJS();
  if (raw == null) return config;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    warn('should be a map of settings, using defaults. Valid keys: columns, noStatusColumn, types, wip');
    return config;
  }
  // A key with no value (`types:`, half-written) means the default, silently: it can't break anything.
  const data = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null)) as Record<string, unknown>;

  if (data.columns !== undefined) {
    if (Array.isArray(data.columns)) {
      for (const col of data.columns) {
        if (col == null || typeof col === 'object') warn('a column must be text, e.g. columns: [todo, doing, done]; skipped one entry');
        else config.columns.push(String(col));
      }
    } else warn('columns must be a list, e.g. columns: [todo, doing, done]');
  }

  if (data.noStatusColumn !== undefined) {
    const v = data.noStatusColumn;
    if (typeof v === 'string' && v.trim()) config.noStatusColumn = v;
    else warn('noStatusColumn must be text, e.g. noStatusColumn: Inbox');
  }

  if (data.types !== undefined) {
    const types = data.types;
    if (types === null || typeof types !== 'object' || Array.isArray(types)) {
      warn('types must be a map of type to color, e.g. types: { bug: red }');
    } else {
      for (const [type, value] of Object.entries(types)) {
        const color = String(value).trim().toLowerCase();
        if (isColor(color)) config.types[norm(type)] = color;
        else warn(`unknown color "${value}" for type "${type}". Use one of: ${PALETTE.join(', ')}`);
      }
    }
  }

  if (data.wip !== undefined) {
    const wip = data.wip;
    if (wip === null || typeof wip !== 'object' || Array.isArray(wip)) {
      warn('wip must be a map of column to limit, e.g. wip: { doing: 3 }');
    } else {
      for (const [column, value] of Object.entries(wip)) {
        if (Number.isInteger(value) && (value as number) >= 1) config.wip[norm(column)] = value as number;
        else warn(`wip for "${column}" must be a whole number of 1 or more, e.g. wip: { doing: 3 }`);
      }
    }
  }
  return config;
}

/** A column's WIP limit, found by its label as shown on the board (case and spaces ignored). */
export function wipLimit(label: string, wip: Record<string, number>): number | null {
  return Object.hasOwn(wip, norm(label)) ? wip[norm(label)] : null;
}

/** Configured color first, then the built-in list; unknown or missing type gets no color. */
export function typeColor(type: string | null, configured: Record<string, Color>): Color | null {
  if (!type) return null;
  const t = norm(type);
  return configured[t] ?? BUILT_IN[t] ?? null;
}

export function setConfigColumns(text: string, columns: string[]): string {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error(`${CONFIG_FILE} is not valid YAML`);
  const node = doc.createNode(columns);
  node.flow = true;
  doc.set('columns', node);
  return String(doc);
}

/** Configured columns first (even if empty), then known statuses in the common order, then alphabetical. */
export function orderColumns(statuses: string[], configured: string[]): string[] {
  const rank = (s: string) => {
    const i = COMMON.indexOf(s.toLowerCase());
    return i < 0 ? COMMON.length : i;
  };
  const rest = [...new Set(statuses)].filter((s) => !configured.includes(s))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return [...new Set(configured), ...rest];
}

/**
 * Swimlanes: top-level cards first (an unnamed lane, only while it has active cards), then lane folders in
 * natural, case-insensitive order. Archived cards keep a folder lane alive. `[null]` alone is a plain board.
 */
export function orderLanes(cards: { lane: string | null; archived: string | null }[]): (string | null)[] {
  const named = [...new Set(cards.flatMap((c) => (c.lane === null ? [] : [c.lane])))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || a.localeCompare(b));
  return [...(cards.some((c) => c.lane === null && !c.archived) || !named.length ? [null] : []), ...named];
}

// ---- Card order within a column (priority: top = most important) ----

const STEP = 1000;
const MIN_GAP = 0.001;

export interface Rankable { name: string; rank: number | null; created: string }

/** Ranked cards by number, then unranked cards oldest first. */
export function rankOrder(a: Rankable, b: Rankable): number {
  if (a.rank !== null && b.rank !== null) return a.rank - b.rank || a.name.localeCompare(b.name);
  if (a.rank !== null) return -1;
  if (b.rank !== null) return 1;
  return a.created.localeCompare(b.created) || a.name.localeCompare(b.name);
}

const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Where a card lands when placed above `before` (or at the bottom when null) in `column`
 * (sorted with rankOrder, without the card being moved). Returns the moved card's new rank,
 * plus rank updates for other cards: unranked cards above the drop point, or the whole column
 * when the gap has run out.
 */
export function placeCard(column: Rankable[], before: string | null): { rank: number; updates: { name: string; rank: number }[] } {
  const at = before === null ? column.length : column.findIndex((c) => c.name === before);
  if (at < 0) throw new Error(`No card "${before}" in that column`);
  const updates = new Map<string, number>();

  // Cards above the drop point need a rank so the moved card can sort after them.
  let above: number | null = null;
  for (const c of column.slice(0, at)) {
    const rank: number = c.rank ?? (above ?? 0) + STEP;
    if (c.rank === null) updates.set(c.name, rank);
    above = rank;
  }
  const below = column[at]?.rank ?? null; // an unranked card below is no upper bound

  let rank: number;
  if (below === null) rank = (above ?? 0) + STEP;
  else if (above === null) rank = below - STEP;
  else if (below - above >= MIN_GAP * 2) rank = tidy((above + below) / 2);
  else {
    // Gap used up: renumber this column (ranked cards and the moved one) in clean steps.
    const order: (Rankable | null)[] = [...column.slice(0, at), null, ...column.slice(at).filter((c) => c.rank !== null)];
    rank = 0;
    order.forEach((c, i) => {
      const r = (i + 1) * STEP;
      if (c === null) rank = r; // the moved card
      else if (c.rank !== r) updates.set(c.name, r);
      else updates.delete(c.name);
    });
  }
  return { rank, updates: [...updates].map(([name, r]) => ({ name, rank: r })) };
}

// ---- Replay: how cards moved over time, rebuilt from their changelogs ----

export interface Step { at: number; status: string | null; archived: boolean } // state from `at` (ms) on
export interface ReplayCard { name: string; status: string | null; archived: string | null; created: string; history: string[] }

// The name never contains ": ", so a heading or file name that mentions "status: a → b" can't pass for a change.
const CHANGE = /^(\S+) (?:(?!: ).)+? (status|archived): (.*?) → (.*)$/;
const CREATED = /^(\S+) .+? card: created$/;
const logValue = (v: string) => (v === '(none)' ? null : v);

/**
 * A card's states over time. It appears at `card: created` (else `created`, which is the file
 * birthtime when missing), in the `from` of its first status change. Only status and archive are
 * replayed. If the log doesn't end in the card's current state (edited outside the UI), it
 * jumps there at `end`.
 *
 * `logged` marks the steps the changelog vouches for: the first step only when it comes from
 * `card: created`, and never the jump at `end`. Stats measures only logged moves.
 */
export function cardTimeline(card: ReplayCard, end: number): { steps: Step[]; logged: boolean[] } {
  let appear = Date.parse(card.created);
  let createdLogged = false;
  const changes: { at: number; field: string; from: string | null; to: string | null }[] = [];
  for (const line of card.history) {
    const m = CHANGE.exec(line);
    const at = Date.parse((m ?? CREATED.exec(line))?.[1] ?? '');
    if (Number.isNaN(at)) continue;
    if (m) changes.push({ at, field: m[2], from: logValue(m[3]), to: logValue(m[4]) });
    else { appear = at; createdLogged = true; }
  }
  changes.sort((a, b) => a.at - b.at);
  const first = (field: string) => changes.find((c) => c.field === field);
  let state = { status: first('status') ? first('status')!.from : card.status, archived: first('archived')?.from != null };
  const start = Math.min(Number.isNaN(appear) ? end : appear, changes[0]?.at ?? end);
  const steps: Step[] = [{ at: start, ...state }];
  // A logged change dated before `card: created` comes first, so the start is then a guess.
  const logged = [createdLogged && start === appear];
  for (const c of changes) {
    state = c.field === 'status' ? { ...state, status: c.to } : { ...state, archived: c.to !== null };
    steps.push({ at: c.at, ...state });
    logged.push(true);
  }
  const now = { status: card.status, archived: card.archived !== null };
  if (state.status !== now.status || state.archived !== now.archived) {
    steps.push({ at: end, ...now });
    logged.push(false);
  }
  return { steps, logged };
}

/** Everything the browser needs to play the board back from the first event to `end`. */
export function replay(cards: ReplayCard[], current: (string | null)[], config: { columns: string[]; noStatusColumn: string; wip: Record<string, number> }, end: number) {
  const steps = Object.fromEntries(cards.map((c) => [c.name, cardTimeline(c, end).steps]));
  const all = Object.values(steps).flat();
  const statuses = all.flatMap((s) => (s.status === null ? [] : [s.status]));
  const keys: (string | null)[] = orderColumns([...statuses, ...current.filter((k) => k !== null)], config.columns);
  if (current.includes(null) || all.some((s) => s.status === null)) keys.unshift(null);
  return {
    start: Math.min(end, ...all.map((s) => s.at)),
    end,
    columns: keys.map((key) => {
      const label = key ?? config.noStatusColumn;
      return { key, label, current: current.includes(key), limit: wipLimit(label, config.wip) };
    }),
    steps,
  };
}
