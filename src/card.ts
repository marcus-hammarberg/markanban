// A card is a markdown file: optional YAML front-matter, a body, and an optional
// trailing "## Changelog" section. All edits are targeted text edits so whatever
// the user wrote (comments, key order, unknown fields, line endings) survives.
import { parseDocument, isMap, isScalar, isSeq, Document, type Pair, type Node, type YAMLSeq } from 'yaml';

const KNOWN = ['heading', 'status', 'type', 'assignee', 'tags', 'created', 'archived', 'rank'] as const;
const EDITABLE = ['heading', 'status', 'type', 'assignee', 'tags'];

export interface Card {
  name: string; // path in the board folder: `fix-bug.md`, or `frontend/fix-bug.md` in a lane
  lane: string | null; // the lane folder, null at the top level
  heading: string;
  status: string | null;
  type: string | null;
  assignee: string | null;
  tags: string[];
  created: string;
  birthtime?: true; // `created` is only the file's birthtime (no `created` field): a guess
  archived: string | null;
  rank: number | null; // position in its column: lower is higher up (more important)
  rankError?: string;
  mtime: string;
  body: string;
  history: string[];
  comments: Comment[];
  extra: Record<string, string>;
  conflict: boolean;
  error?: string;
}

export interface FileMeta { name: string; created: string; mtime: string }

export interface Change {
  fields?: Record<string, string | null>;
  body?: string;
  archive?: boolean;
  comment?: string;
  lane?: { from: string | null; to: string | null }; // the file was just moved to another lane: logged, nothing else changes
  attachment?: string; // name of a file just uploaded to the card's folder: logged, nothing else changes
  rank?: number; // board housekeeping: written to front-matter, never logged
  created?: string; // the file's birthtime, stamped on the first write if the card has no `created`
}

// File layout: [front-matter] body [## Comments] [## Changelog] — the last two are optional.
interface Parts { bom: string; eol: string; head: string; fm: string | null; body: string; comments: string | null; log: string | null }

const lastHeading = (text: string, re: RegExp) => {
  let idx = -1;
  for (const m of text.matchAll(re)) idx = m.index;
  return idx;
};

function split(raw: string): Parts {
  // Mixed endings: the majority wins, so one stray CRLF doesn't convert the whole file (a tie stays LF).
  const crlf = raw.split('\r\n').length - 1;
  const eol = crlf > raw.split('\n').length - 1 - crlf ? '\r\n' : '\n';
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''; // a UTF-8 BOM is the user's byte order mark: kept first in the file
  const text = raw.slice(bom.length).replace(/\r\n/g, '\n');
  let fm: string | null = null;
  let rest = text;
  if (text.startsWith('---\n')) {
    const lines = text.split('\n');
    const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
    if (close > 0) {
      fm = lines.slice(1, close).join('\n');
      rest = lines.slice(close + 1).join('\n');
    }
  }
  const logAt = lastHeading(rest, /^## Changelog[ \t]*$/gm);
  const beforeLog = logAt < 0 ? rest : rest.slice(0, logAt);
  const commentsAt = lastHeading(beforeLog, /^## Comments[ \t]*$/gm);
  return {
    bom,
    eol,
    head: text.slice(0, text.length - rest.length),
    fm,
    body: commentsAt < 0 ? beforeLog : beforeLog.slice(0, commentsAt),
    comments: commentsAt < 0 ? null : beforeLog.slice(commentsAt),
    log: logAt < 0 ? null : rest.slice(logAt),
  };
}

export interface Comment { at: string; who: string; text: string }

function parseComments(section: string | null): Comment[] {
  if (!section) return [];
  return section.split(/^### /m).slice(1).map((chunk) => {
    const [first, ...rest] = chunk.split('\n');
    const [at = '', who = ''] = first.trim().split(/\s+/);
    return { at, who, text: rest.join('\n').trim() };
  });
}

// Headings inside a comment would end the comment (or the section), so demote them.
const commentText = (text: string) => text.replace(/\r\n/g, '\n').trim().replace(/^#{1,3}(?=\s)/gm, '####');

const str = (v: unknown) => (v == null || v === '' ? null : String(v));

const toTags = (v: unknown): string[] =>
  v == null ? [] : (Array.isArray(v) ? v.map(String) : String(v).split(',')).map((t) => t.trim()).filter(Boolean);

const h1 = (body: string) => /^# +(.+)$/m.exec(body)?.[1].trim() ?? null;

const fileHeading = (name: string) => name.split('/').pop()!.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim();

// Dropbox "(x's conflicted copy …)", Google Drive / OneDrive "(1)".
const CONFLICT = /\((\d+|[^)]*conflict[^)]*)\)\.md$/i;

function readDoc(fm: string | null) {
  const doc = parseDocument(fm ?? '');
  const error = doc.errors[0]?.message;
  const data = error ? {} : ((doc.toJS() ?? {}) as Record<string, unknown>);
  return { doc, error, data: typeof data === 'object' && !Array.isArray(data) ? data : {} };
}

// A broken hand-written rank is treated as "no rank" and flagged; the next move fixes it.
function parseRank(v: unknown): { rank: number | null; rankError?: string } {
  if (v == null) return { rank: null };
  if (typeof v === 'number' && Number.isFinite(v)) return { rank: v };
  return { rank: null, rankError: `rank must be a number (found ${JSON.stringify(v)})` };
}

export function parseCard(raw: string, meta: FileMeta): Card {
  const p = split(raw);
  const { data, error } = readDoc(p.fm);
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!(KNOWN as readonly string[]).includes(k)) extra[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return {
    name: meta.name,
    lane: meta.name.includes('/') ? meta.name.split('/')[0] : null,
    heading: str(data.heading) ?? h1(p.body) ?? fileHeading(meta.name),
    status: str(data.status)?.trim() || null,
    type: str(data.type),
    assignee: str(data.assignee),
    tags: toTags(data.tags),
    created: str(data.created) ?? meta.created,
    ...(str(data.created) ? {} : { birthtime: true as const }),
    archived: str(data.archived),
    ...parseRank(data.rank),
    mtime: meta.mtime,
    body: p.body,
    history: (p.log ?? '').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)),
    comments: parseComments(p.comments),
    extra,
    conflict: CONFLICT.test(meta.name),
    ...(error ? { error } : {}),
  };
}

const fmt = (v: unknown) => {
  const s = Array.isArray(v) ? v.join(', ') : str(v);
  return s == null || s === '' ? '(none)' : s.replace(/\s+/g, ' ');
};

// Our own section and comment headings get a blank line after them (markdownlint MD022).
// Also upgrades files written before this rule. Never applied to the user's body.
const spaceHeadings = (s: string) => s.replace(/^(#{2,3} .*)\n(?!\n)/gm, '$1\n\n');

// A heading is one line; a line break would let it inject headings such as `## Changelog`.
const checkHeading = (h: string) => { if (/[\r\n]/.test(h)) throw new Error('Heading must be a single line'); };

const normBody = (b: string) => b.replace(/\r\n/g, '\n').trimEnd();

// A new scalar as YAML text. Plain only if YAML 1.1 readers agree it is a string (`yes`, `off`, `1_000` get quoted).
function scalar(value: unknown): string {
  const plain = new Document(value).toString({ lineWidth: 0 }).trimEnd();
  const as11 = typeof value === 'string' ? parseDocument(plain, { version: '1.1' }).toJS() : value;
  return typeof as11 === 'boolean' || typeof as11 === 'number' && typeof value === 'string'
    ? new Document(value, { version: '1.1' }).toString({ lineWidth: 0 }).trimEnd()
    : plain;
}

function pairText(key: string, value: unknown): string {
  if (!isSeq(value)) return `${key}: ${scalar(value)}\n`;
  const d = new Document();
  d.set(key, value);
  return d.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/**
 * Set (or with null, delete) one top-level key by splicing the front-matter text, so every line it
 * doesn't touch stays byte-for-byte. `src` is the block's lines, each ending in "\n".
 * A single-line scalar gets just its value replaced (key spacing and inline comment stay); anything
 * else (collection, multi-line or empty value) has its whole lines replaced. New keys go last.
 */
function spliceKey(src: string, key: string, value: unknown): string {
  const doc = parseDocument(src);
  if (doc.contents != null && !(isMap(doc.contents) && !doc.contents.flow)) throw new Error('Front-matter must be a block of key: value lines');
  const pair = (doc.contents?.items as Pair<Node, Node | null>[] | undefined)?.find((p) => isScalar(p.key) && p.key.value === key);
  let out: string;
  if (!pair) out = value == null ? src : src + pairText(key, value);
  else {
    const v = pair.value;
    const old = v?.range ? src.slice(v.range[0], v.range[1]) : '';
    const text = value == null || isSeq(value) ? '' : scalar(value);
    if (v?.range && isScalar(v) && old && !old.includes('\n') && text && !text.includes('\n')) {
      out = src.slice(0, v.range[0]) + text + src.slice(v.range[1]);
    } else {
      const start = src.lastIndexOf('\n', pair.key!.range![0] - 1) + 1;
      let end = v?.range?.[1] ?? pair.key!.range![1];
      while (end > start && src[end - 1] === '\n') end--;
      end = src.indexOf('\n', end) + 1;
      out = src.slice(0, start) + (value == null ? '' : pairText(key, value)) + src.slice(end);
    }
  }
  const check = parseDocument(out);
  const got = check.errors.length ? Symbol('invalid') : check.get(key);
  const want = isSeq(value) ? value.toJSON() : value ?? undefined;
  if (JSON.stringify(isSeq(got) ? got.toJSON() : got) !== JSON.stringify(want)) throw new Error(`Could not write "${key}" into the front-matter`);
  return out;
}

/** Apply a UI change to a file's text. Returns the new text (unchanged if nothing changed). */
export function applyChange(raw: string, change: Change, who: string, now: string): string {
  const p = split(raw);
  const { doc, error, data } = readDoc(p.fm);
  if (error) throw new Error(`Front-matter is not valid YAML: ${error}`);
  const log: string[] = [];
  let fm = p.fm ? `${p.fm}\n` : '';
  let docChanged = false;
  const record = (field: string, from: unknown, to: unknown) => log.push(`- ${now} ${who} ${field}: ${fmt(from)} → ${fmt(to)}`);
  const setKey = (key: string, value: unknown) => {
    fm = spliceKey(fm, key, value);
    docChanged = true;
  };

  if (change.body !== undefined && normBody(change.body) !== normBody(p.body)) {
    p.body = normBody(change.body) + '\n';
    log.push(`- ${now} ${who} body: edited`);
  }

  for (const [key, rawValue] of Object.entries(change.fields ?? {})) {
    if (!EDITABLE.includes(key)) throw new Error(`Field "${key}" is not editable`);
    const value = rawValue == null ? null : rawValue.trim() || null;

    if (key === 'heading') {
      if (value !== null) checkHeading(value);
      const old = str(data.heading) ?? h1(p.body);
      if (value === old || value === null) {
        if (value === null && doc.has('heading')) { record(key, data.heading, null); setKey(key, null); }
        continue;
      }
      if (!doc.has('heading') && h1(p.body) !== null) p.body = p.body.replace(/^# +.+$/m, () => `# ${value}`);
      else setKey(key, value);
      record(key, old, value);
      continue;
    }

    if (key === 'tags') {
      const tags = toTags(value);
      if (fmt(tags) === fmt(toTags(data.tags))) continue;
      const old = doc.get('tags', true);
      let next: unknown = tags.length ? tags.join(', ') : null;
      if (tags.length && isSeq(old)) {
        const node = doc.createNode(tags) as YAMLSeq;
        node.flow = old.flow;
        next = node;
      }
      record(key, toTags(data.tags), tags);
      setKey(key, next);
      continue;
    }

    if (fmt(value) === fmt(data[key])) continue;
    record(key, data[key], value);
    setKey(key, value);
  }

  if (change.archive === true && !data.archived) { record('archived', null, now); setKey('archived', now); }
  if (change.archive === false && data.archived) { record('archived', data.archived, null); setKey('archived', null); }

  let comments = p.comments;
  if (change.comment !== undefined) {
    const text = commentText(change.comment);
    if (!text) throw new Error('Comment is empty');
    comments = (comments ? comments.replace(/\s*$/, '\n\n') : '## Comments\n') + `### ${now} ${who}\n\n${text}\n`;
    log.push(`- ${now} ${who} comment: added`);
  }

  if (change.lane && change.lane.from !== change.lane.to) record('lane', change.lane.from, change.lane.to);

  if (change.attachment !== undefined) {
    if (/[\r\n]/.test(change.attachment)) throw new Error('Attachment name must be a single line');
    log.push(`- ${now} ${who} attachment: added ${change.attachment}`);
  }

  if (change.rank !== undefined && data.rank !== change.rank) setKey('rank', change.rank);

  if (!log.length && !docChanged) return raw;
  // The atomic write replaces the file, which resets its birthtime. Keep the date in the file instead.
  if (change.created && !data.created) setKey('created', change.created);

  let head = p.head;
  if (docChanged) {
    // The closing `---` line as written; a block left with nothing in it (no keys, no comments) is removed.
    const close = p.fm === null ? '---\n' : p.head.slice(p.head.lastIndexOf('\n', p.head.length - 2) + 1);
    head = fm.trim() ? `---\n${fm}${close}` : '';
  }
  head = p.bom + head;
  const eol = (out: string) => (p.eol === '\n' ? out : out.replace(/\n/g, p.eol));
  // Front-matter-only change (rank): leave the rest of the file exactly as it was.
  if (!log.length) return eol(head + p.body + (p.comments ?? '') + (p.log ?? ''));

  // Sections followed by another section end with a blank line.
  const spaced = (s: string) => (s === '' ? '' : s.replace(/\n*$/, '\n\n'));
  const tail = spaceHeadings((p.log ?? '## Changelog\n').replace(/\n*$/, '\n'));
  const out = head + spaced(p.body) + (comments === null ? '' : spaced(spaceHeadings(comments))) + tail + log.join('\n') + '\n';
  return eol(out);
}

export function slug(heading: string): string {
  const s = heading.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s || 'card';
}

export function newCard(heading: string, status: string | null, who: string, now: string): string {
  checkHeading(heading);
  const doc = parseDocument('');
  if (status) doc.set('status', status);
  doc.set('created', now);
  return `---\n${String(doc)}---\n# ${heading.trim()}\n\n## Changelog\n\n- ${now} ${who} card: created\n`;
}
