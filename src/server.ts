// HTTP API + static UI. The browser only ever talks to this API, never to files.
import { createHash } from 'node:crypto';
import http from 'node:http';
import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyChange, newCard, parseCard, slug, type Change } from './card.ts';
import { CONFIG_FILE, orderColumns, orderLanes, parseConfig, placeCard, rankOrder, replay, setConfigColumns, typeColor, wipLimit } from './board.ts';
import { stats } from './stats.ts';
import type { Storage } from './storage.ts';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const MAX_BODY = 1_000_000;
const MAX_ATTACHMENT = 50 * 1024 * 1024;
// Only these show in the browser; everything else downloads, so an .html or .svg can't run script here.
const INLINE: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
// ISO 8601 UTC, whole seconds: the timestamp format used in every card file.
const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/** An own theme (--theme): one self-contained CSS file from anywhere, named after its file. See SPEC: Theming. */
export interface Theme { name: string; file: string }

/** The own theme's name (its file name without .css). Throws a message for the CLI when the file can't be one. */
export function checkTheme(file: string): string {
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st) throw new Error(`Theme file not found: ${file}`);
  if (!st.isFile()) throw new Error(`Theme is not a file: ${file}`);
  if (path.extname(file) !== '.css') throw new Error(`A theme must be a .css file: ${file}`);
  const name = path.basename(file, '.css');
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`A theme is named after its file, so use letters, digits, - and _ only: "${name}.css"`);
  // The menu's own values and the built-in theme files.
  const taken = ['system', 'light', ...readdirSync(path.join(PUBLIC, 'themes')).filter((f) => f.endsWith('.css')).map((f) => f.slice(0, -4)).sort()];
  if (taken.includes(name)) throw new Error(`"${name}" is a built-in theme (${taken.join(', ')}). Rename the file.`);
  return name;
}

// The own theme joins the page as it is served: the flag on <html> (wins before first paint),
// its stylesheet after the built-in ones, its option last in the theme menu. The name is checked, so it is safe here.
const withTheme = (html: string, name: string) => html
  .replace('<html lang="en">', () => `<html lang="en" data-cli-theme="${name}">`)
  .replace('</head>', () => `  <link rel="stylesheet" href="theme.css">\n</head>`)
  .replace(/(<select id="theme"[\s\S]*?)(\n\s*<\/select>)/, (_, menu, end) => `${menu}\n      <option value="${name}">${name}</option>${end}`);

class HttpError extends Error {
  status: number;
  data?: Record<string, unknown>; // extra fields for the JSON error response
  constructor(status: number, message: string, data?: Record<string, unknown>) { super(message); this.status = status; this.data = data; }
}

// What a body edit started from. Only the body: comments, fields and moves never make an open dialog stale.
const bodyVersion = (body: string) => createHash('sha256').update(body.trimEnd()).digest('base64url').slice(0, 16);

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  // Requiring application/json forces a CORS preflight, so other websites can't post here.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Expected application/json');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* fall through */ }
  throw new HttpError(400, 'Invalid JSON');
}

const optString = (v: unknown, field: string) => {
  if (v == null || typeof v === 'string') return v as string | null | undefined;
  throw new HttpError(400, `${field} must be a string`);
};

export function createServer(storage: Storage, user: string, theme?: Theme) {
  const clients = new Set<http.ServerResponse>();
  // Writes are read-modify-write: run them one at a time so two requests can't both edit the same old copy.
  // ponytail: one queue for the whole board; per-file queues if a busy board ever makes this slow.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };
  const stopWatching = storage.watch(() => { for (const c of clients) c.write('data: change\n\n'); });

  async function board() {
    const config = parseConfig((await storage.read(CONFIG_FILE)) ?? '');
    // All board rules are decided here; the browser only displays the result.
    const { files, unreadable, warnings: found } = await storage.list();
    const cards = (await Promise.all(files.map(async (f) => {
      const card = parseCard(f.text, f);
      return { ...card, bodyVersion: bodyVersion(card.body), color: typeColor(card.type, config.types), attachments: await storage.listAttachments(f.name) };
    }))).sort(rankOrder); // within each column: priority order, top first
    const active = cards.filter((c) => !c.archived);
    const keys: (string | null)[] = orderColumns(active.flatMap((c) => (c.status ? [c.status] : [])), config.columns);
    if (active.some((c) => !c.status)) keys.unshift(null);
    const columns = keys.map((key) => {
      const label = key ?? config.noStatusColumn;
      // WIP: every active card in the column, across lanes; the browser's filters don't change it.
      return { key, label, limit: wipLimit(label, config.wip), count: active.filter((c) => (c.status || null) === key).length };
    });
    const { warnings, ...settings } = config;
    warnings.push(...found, ...unreadable.map((u) => `${u.name} could not be read and is not shown (${u.message})`));
    return { folder: path.basename(storage.dir), user, config: settings, warnings, columns, lanes: orderLanes(cards), cards };
  }

  async function createCard(body: Record<string, unknown>) {
    const heading = optString(body.heading, 'heading')?.trim();
    if (!heading) throw new HttpError(400, 'heading is required');
    const status = optString(body.status, 'status')?.trim() || null;
    if (/[\r\n]/.test(heading)) throw new HttpError(400, 'Heading must be a single line');
    const base = slug(heading);
    for (let i = 1; i < 1000; i++) {
      const name = `${base}${i > 1 ? `-${i}` : ''}.md`;
      // A folder with files under this name (a lane, say) would become the new card's attachments.
      if ((await storage.listAttachments(name)).length) continue;
      try {
        await storage.write(name, newCard(heading, status, user, now()), { create: true });
        return { name };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new HttpError(409, 'Could not find a free file name');
  }

  // Applies a change to a card's text. A card without `created` gets its birthtime stamped
  // (see Change.created), so the atomic write can't reset the date it shows.
  async function applyTo(name: string, raw: string, change: Change) {
    if (parseCard(raw, { name, created: '', mtime: '' }).created === '') {
      const file = (await storage.list()).files.find((f) => f.name === name);
      if (file) change = { ...change, created: file.created.replace(/\.\d+Z$/, 'Z') };
    }
    return applyChange(raw, change, user, now());
  }

  async function updateCard(name: string, body: Record<string, unknown>) {
    const change: Change = {};
    if (body.fields !== undefined) {
      if (!body.fields || typeof body.fields !== 'object') throw new HttpError(400, 'fields must be an object');
      change.fields = Object.fromEntries(Object.entries(body.fields).map(([k, v]) => [k, optString(v, k) ?? null]));
    }
    if (body.body !== undefined) change.body = optString(body.body, 'body') ?? '';
    if (body.comment !== undefined) change.comment = optString(body.comment, 'comment') ?? '';
    if (body.archive !== undefined) {
      if (typeof body.archive !== 'boolean') throw new HttpError(400, 'archive must be a boolean');
      change.archive = body.archive;
    }
    // Swimlanes: moving to another lane (null = the top level) moves the file; the lane must exist.
    let target = name;
    let laneChange: Change['lane'];
    if (body.lane !== undefined) {
      const lane = body.lane;
      if (lane !== null && typeof lane !== 'string') throw new HttpError(400, 'lane must be a lane name or null');
      const { cards } = await board();
      const card = cards.find((c) => c.name === name);
      if (!card) throw new HttpError(404, `No card ${name}`);
      if (lane !== card.lane) {
        if (lane !== null && !cards.some((c) => c.lane === lane)) throw new HttpError(400, `No lane ${lane}`);
        const file = name.split('/').pop()!;
        target = lane === null ? file : `${lane}/${file}`;
        laneChange = { from: card.lane, to: lane };
      }
    }
    // Card order: the browser says where ("above card X", or the bottom); the server ranks.
    let rankUpdates: { name: string; rank: number }[] = [];
    if (body.place !== undefined) {
      const place = body.place as { before?: unknown } | null;
      if (!place || typeof place !== 'object' || !('before' in place) || (place.before !== null && typeof place.before !== 'string')) {
        throw new HttpError(400, 'place must be { "before": <card name> | null }');
      }
      const { cards } = await board();
      const card = cards.find((c) => c.name === name);
      if (!card) throw new HttpError(404, `No card ${name}`);
      const status = change.fields && 'status' in change.fields ? change.fields.status?.trim() || null : card.status;
      const lane = laneChange ? laneChange.to : card.lane;
      const column = cards.filter((c) => !c.archived && c.name !== name && c.status === status && c.lane === lane).sort(rankOrder);
      try {
        const plan = placeCard(column, place.before);
        change.rank = plan.rank;
        rankUpdates = plan.updates;
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    // Re-read right before writing so external edits are never overwritten with a stale copy.
    let raw = await storage.read(name);
    if (raw === null) throw new HttpError(404, `No card ${name}`);
    // The body changed in the folder since the dialog opened: refuse rather than overwrite it (nothing is written).
    if (change.body !== undefined && typeof body.bodyVersion === 'string') {
      const { body: theirs } = parseCard(raw, { name, created: '', mtime: '' });
      if (bodyVersion(theirs) !== body.bodyVersion && (await applyTo(name, raw, { body: change.body })) !== raw) {
        throw new HttpError(409, 'This card was changed in the folder while you were editing.', { current: { body: theirs, bodyVersion: bodyVersion(theirs) } });
      }
    }
    let next: string;
    try {
      next = await applyTo(name, raw, change);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (laneChange) {
      // The change applies cleanly (checked above), so move the file, then log the move in its new place.
      await storage.move(name, target);
      change.lane = laneChange;
      raw = (await storage.read(target)) ?? raw;
      next = await applyTo(target, raw, change);
    }
    if (next === raw && !rankUpdates.length) return { name };
    const before = await statusColumns();
    for (const u of rankUpdates) {
      const text = await storage.read(u.name);
      if (text === null) continue;
      const ranked = await applyTo(u.name, text, { rank: u.rank });
      if (ranked !== text) await storage.write(u.name, ranked);
    }
    if (next !== raw) await storage.write(target, next);
    await keepColumns(before);
    return { name: target };
  }

  // Uploads are raw bytes, not JSON, so the CSRF guard is a custom header instead: a cross-site page
  // can't send one without a CORS preflight, and this server never answers preflights.
  async function uploadAttachment(card: string, wanted: string | null, req: http.IncomingMessage) {
    if (req.headers['x-markanban'] !== '1') throw new HttpError(403, 'Missing X-Markanban header');
    if (!wanted?.trim()) throw new HttpError(400, 'name is required');
    if (Number(req.headers['content-length']) > MAX_ATTACHMENT) throw new HttpError(413, 'Attachments can be at most 50 MB');
    if ((await storage.read(card)) === null) throw new HttpError(404, `No card ${card}`);
    async function* limited() {
      let size = 0;
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_ATTACHMENT) throw new HttpError(413, 'Attachments can be at most 50 MB');
        yield chunk;
      }
    }
    const name = await storage.writeAttachment(card, wanted, limited());
    // The file is saved; a changelog problem (say, broken front-matter) must not lose it.
    try {
      await serial(async () => {
        const raw = await storage.read(card);
        if (raw !== null) await storage.write(card, await applyTo(card, raw, { attachment: name }));
      });
      return { name };
    } catch (e) {
      return { name, warning: `${name} was saved, but the changelog line could not be written (${(e as Error).message})` };
    }
  }

  async function serveAttachment(card: string, file: string, res: http.ServerResponse) {
    const data = await storage.readAttachment(card, file);
    if (data === null) throw new HttpError(404, 'Not found');
    const type = INLINE[path.extname(file).toLowerCase()];
    res.writeHead(200, {
      'content-type': type ?? 'application/octet-stream',
      'content-disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',
    });
    res.end(data);
  }

  const statusColumns = async () => (await board()).columns.flatMap((c) => (c.key === null ? [] : [c.key]));

  // A column you can see doesn't vanish because a board action emptied it: if one would,
  // save the column order (before the action, plus any new columns) to .markanban.yml.
  // Boards where nothing disappears stay zero-config.
  async function keepColumns(before: string[]) {
    const after = await statusColumns();
    if (before.every((c) => after.includes(c))) return;
    const text = (await storage.read(CONFIG_FILE)) ?? '';
    try {
      await storage.write(CONFIG_FILE, setConfigColumns(text, [...before, ...after.filter((c) => !before.includes(c))]));
    } catch {
      // Unparseable config: leave it alone. The board already shows a warning about it.
    }
  }

  async function saveColumns(body: Record<string, unknown>) {
    const cols = body.columns;
    if (!Array.isArray(cols) || !cols.every((c) => typeof c === 'string')) throw new HttpError(400, 'columns must be a list of strings');
    let text: string;
    try {
      text = setConfigColumns((await storage.read(CONFIG_FILE)) ?? '', cols);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    await storage.write(CONFIG_FILE, text);
    return { ok: true };
  }

  async function serveStatic(pathname: string, res: http.ServerResponse) {
    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const full = path.join(PUBLIC, rel);
    if (!full.startsWith(PUBLIC)) throw new HttpError(404, 'Not found');
    try {
      const data = await readFile(full);
      res.writeHead(200, { 'content-type': TYPES[path.extname(full)] ?? 'application/octet-stream' });
      res.end(theme && rel === 'index.html' ? withTheme(data.toString('utf8'), theme.name) : data);
    } catch {
      throw new HttpError(404, 'Not found');
    }
  }

  // Read on every request, so editing a theme is save and reload. Only this one file is served, never its folder.
  async function serveTheme(file: string, res: http.ServerResponse) {
    let data: Buffer;
    try { data = await readFile(file); } catch { throw new HttpError(404, 'Not found'); }
    res.writeHead(200, { 'content-type': 'text/css', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    try {
      // Block DNS-rebinding: only answer requests addressed to localhost.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) throw new HttpError(403, 'Forbidden host');

      const url = new URL(req.url ?? '/', 'http://localhost');
      const send = (data: unknown, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const decode = (s: string) => {
        try { return decodeURIComponent(s); } catch { throw new HttpError(400, 'Malformed URL encoding'); }
      };
      const cardMatch = /^\/api\/cards\/([^/]+)$/.exec(url.pathname);
      const attachMatch = /^\/api\/cards\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(url.pathname);

      if (req.method === 'GET' && url.pathname === '/api/board') {
        const b = await board();
        return send({ ...b, replay: replay(b.cards, b.columns.map((c) => c.key), b.config, Date.now()) });
      }
      if (req.method === 'GET' && url.pathname === '/api/stats') {
        const b = await board();
        const q = url.searchParams;
        const opt = (k: string) => q.get(k) ?? undefined;
        // type absent = all types; type= (empty) = cards without a type.
        const type = q.has('type') ? q.get('type') || null : undefined;
        return send(stats(b.cards, b.columns.map((c) => c.key), b.config, Date.now(), { fromCreated: q.get('created') === '1', start: opt('start'), end: opt('end'), type, from: opt('from'), to: opt('to'), per: opt('per') }));
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/cards') return send(await serial(async () => createCard(await readJson(req))), 201);
      if (req.method === 'PATCH' && cardMatch) return send(await serial(async () => updateCard(decode(cardMatch[1]), await readJson(req))));
      if (req.method === 'POST' && attachMatch && !attachMatch[2]) {
        return send(await uploadAttachment(decode(attachMatch[1]), url.searchParams.get('name'), req), 201);
      }
      if (req.method === 'GET' && attachMatch?.[2]) {
        return await serveAttachment(decode(attachMatch[1]), decode(attachMatch[2]), res);
      }
      if (req.method === 'PUT' && url.pathname === '/api/config/columns') return send(await serial(async () => saveColumns(await readJson(req))));
      if (req.method === 'GET' && theme && url.pathname === '/theme.css') return await serveTheme(theme.file, res);
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return await serveStatic(url.pathname, res);
      throw new HttpError(404, 'Not found');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : (e as { status?: number }).status ?? 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message, ...(e as HttpError).data }));
    }
  });
  server.on('close', () => {
    stopWatching();
    for (const c of clients) c.end();
  });
  return server;
}
