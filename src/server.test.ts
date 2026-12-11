import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from './storage.ts';
import { checkTheme, createServer } from './server.ts';

test('API: create, move, archive, reorder, and refuse unsafe requests', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'README.md'), '# not a card');
  await writeFile(path.join(dir, 'loose.md'), 'no front-matter');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });

  let board = await (await call('GET', '/api/board')).json();
  assert.deepEqual(board.cards.map((c: { name: string }) => c.name), ['loose.md']);
  assert.deepEqual(board.columns, [{ key: null, label: 'No status', limit: null, count: 1 }]);

  assert.equal((await call('POST', '/api/cards', { heading: 'Fix bug', status: 'todo' })).status, 201);
  assert.equal((await (await call('POST', '/api/cards', { heading: 'Fix bug' })).json()).name, 'fix-bug-2.md');

  assert.equal((await call('PATCH', '/api/cards/fix-bug.md', { fields: { status: 'doing' } })).status, 200);
  assert.match(await readFile(path.join(dir, 'fix-bug.md'), 'utf8'), /- \S+ tester status: todo → doing\n$/);

  await call('PATCH', '/api/cards/loose.md', { archive: true });
  await call('PUT', '/api/config/columns', { columns: ['done', 'doing'] });
  board = await (await call('GET', '/api/board')).json();
  assert.deepEqual(board.columns.map((c: { key: string | null }) => c.key), [null, 'done', 'doing']);
  assert.ok(board.cards.find((c: { name: string }) => c.name === 'loose.md').archived);

  // Colors and config warnings are decided by the server.
  await writeFile(path.join(dir, '.markanban.yml'), 'types:\n  chore: pink\n  bug: reddish\n');
  await call('PATCH', '/api/cards/fix-bug.md', { fields: { type: 'Bug' } });
  await call('PATCH', '/api/cards/fix-bug-2.md', { fields: { type: 'chore' } });
  board = await (await call('GET', '/api/board')).json();
  const color = (name: string) => board.cards.find((c: { name: string }) => c.name === name).color;
  assert.equal(color('fix-bug.md'), 'red');
  assert.equal(color('fix-bug-2.md'), 'pink');
  assert.equal(color('loose.md'), null);
  assert.equal(board.warnings.length, 1);
  assert.match(board.warnings[0], /unknown color "reddish"/);

  // WIP limits: matched by column label, counting active cards (archived loose.md doesn't count).
  await writeFile(path.join(dir, '.markanban.yml'), 'wip:\n  Doing: 1\n  no status: 5\n  gone: 2\n');
  board = await (await call('GET', '/api/board')).json();
  assert.deepEqual(board.columns, [
    { key: null, label: 'No status', limit: 5, count: 1 },
    { key: 'doing', label: 'doing', limit: 1, count: 1 },
  ]);
  assert.deepEqual(board.warnings, [], 'a limit for a column that does not exist is ignored silently');

  // Replay: the server turns changelogs into steps; the browser only plays them.
  const steps = board.replay.steps['fix-bug.md'];
  assert.deepEqual(steps.map((s: { status: string }) => s.status), ['todo', 'doing']);
  assert.ok(board.replay.start <= steps[0].at && steps[1].at <= board.replay.end);

  // Refusals
  assert.equal((await call('PATCH', '/api/cards/..%2Fescape.md', { fields: { status: 'x' } })).status, 400);
  assert.equal((await call('PATCH', '/api/cards/fix-bug.md', { fields: { created: 'x' } })).status, 400);
  assert.equal((await call('PATCH', '/api/cards/missing.md', { fields: { status: 'x' } })).status, 404);
  assert.equal((await call('PATCH', '/api/cards/fix-bug.md', { fields: { status: 'x' } }, { 'content-type': 'text/plain' })).status, 415);
  // fetch() drops custom Host headers, so use node:http for the DNS-rebinding check.
  const rebound = await new Promise<number | undefined>((resolve, reject) =>
    http.get(`${base}/api/board`, { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(rebound, 403);
  assert.ok(!(await readdir(dir)).some((f) => f.endsWith('.tmp')));
});

test('static UI files are served, nothing outside public/ is, and bad JSON is refused', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;

  // Raw request: the path is sent exactly as written (fetch would normalise "../" away first).
  const request = (method: string, rawPath: string, body?: string, contentType = 'application/json') =>
    new Promise<{ status: number; type: string; text: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers: { host: 'localhost', 'content-type': contentType } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), text }));
      });
      req.on('error', reject);
      req.end(body);
    });

  // Static files, with the right content type.
  const index = await request('GET', '/');
  assert.equal(index.status, 200);
  assert.equal(index.type, 'text/html');
  assert.match(index.text, /<title>Markanban<\/title>/);
  assert.equal((await request('GET', '/app.js')).type, 'text/javascript');
  assert.equal((await request('GET', '/style.css')).type, 'text/css');
  assert.equal((await request('GET', '/themes/dark.css')).status, 200);
  assert.equal((await request('GET', '/fonts/permanent-marker.woff2')).type, 'font/woff2');
  assert.equal((await request('GET', '/nope.html')).status, 404);
  assert.equal((await request('GET', '/api/nope')).status, 404);

  // Nothing outside public/ is reachable: package.json and src/ sit right next to it.
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2Fpackage.json', '/..%5Cpackage.json', '/../src/server.ts', '//etc/passwd']) {
    const res = await request('GET', p);
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(res.text, /"dependencies"|createServer|root:/, p);
  }

  // Invalid request bodies are refused with a clear error, and nothing is written.
  const post = (body: string) => request('POST', '/api/cards', body);
  const invalid = await post('{oops');
  assert.equal(invalid.status, 400);
  assert.deepEqual(JSON.parse(invalid.text), { error: 'Invalid JSON' });
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post('"just a string"')).status, 400);
  assert.equal((await post('')).status, 400);
  assert.match((await post('{"heading": 5}')).text, /heading must be a string/);
  assert.equal((await post('{"heading": "  "}')).status, 400);
  assert.equal((await post(JSON.stringify({ heading: 'x'.repeat(1_000_001) }))).status, 413);

  await writeFile(path.join(dir, 'card.md'), '---\nstatus: todo\n---\n# Card\n');
  const patch = (body: string) => request('PATCH', '/api/cards/card.md', body);
  assert.match((await patch('{"fields": {"status": 5}}')).text, /status must be a string/);
  assert.match((await patch('{"fields": "todo"}')).text, /fields must be an object/);
  assert.match((await patch('{"archive": "yes"}')).text, /archive must be a boolean/);
  assert.match((await patch('{"comment": 1}')).text, /comment must be a string/);
  assert.equal(await readFile(path.join(dir, 'card.md'), 'utf8'), '---\nstatus: todo\n---\n# Card\n');
  assert.deepEqual(await readdir(dir), ['card.md']);
});

test('own theme: checked at start-up; served at /theme.css, read on every request; added to the page', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'retro_2-b.css');
  await writeFile(file, ':root[data-theme="retro_2-b"] { --bg: #000; }\n');

  // Start-up checks: the file name is the theme name, so it must be a free, safe name.
  assert.equal(checkTheme(file), 'retro_2-b');
  assert.throws(() => checkTheme(path.join(dir, 'missing.css')), /^Error: Theme file not found: .*missing\.css$/);
  assert.throws(() => checkTheme(dir), /not a file/);
  await writeFile(path.join(dir, 'retro.txt'), '');
  assert.throws(() => checkTheme(path.join(dir, 'retro.txt')), /must be a \.css file/);
  for (const bad of ['my theme.css', 'x"y.css', 'é.css']) {
    await writeFile(path.join(dir, bad), '');
    assert.throws(() => checkTheme(path.join(dir, bad)), /letters, digits, - and _ only/, bad);
  }
  for (const taken of ['system', 'light', 'dark', 'whiteboard']) {
    await writeFile(path.join(dir, `${taken}.css`), '');
    assert.throws(() => checkTheme(path.join(dir, `${taken}.css`)), new RegExp(`"${taken}" is a built-in theme \\(system, light, dark, whiteboard\\)`), taken);
  }

  const server = createServer(createStorage(dir), 'tester', { name: 'retro_2-b', file });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;

  const css = await fetch(`${base}/theme.css`);
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css');
  assert.equal(css.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await css.text(), ':root[data-theme="retro_2-b"] { --bg: #000; }\n');
  // Save and reload: the file is read again.
  await writeFile(file, '/* edited */\n');
  assert.equal(await (await fetch(`${base}/theme.css`)).text(), '/* edited */\n');

  // The page gets the flag (wins before first paint), the stylesheet after the built-in ones, and a menu option after theirs.
  for (const p of ['/', '/index.html']) {
    const html = await (await fetch(base + p)).text();
    assert.match(html, /<html lang="en" data-cli-theme="retro_2-b">/, p);
    assert.match(html, /<link rel="stylesheet" href="themes\/whiteboard.css">\n {2}<link rel="stylesheet" href="theme.css">\n<\/head>/, p);
    assert.match(html, /<option value="whiteboard">[^<]*<\/option>\n {6}<option value="retro_2-b">retro_2-b<\/option>\n {4}<\/select>/, p);
    assert.doesNotMatch(html, new RegExp(dir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), 'the path never reaches the page');
  }

  // Gone while running: 404, the board itself keeps working.
  await rm(file);
  assert.equal((await fetch(`${base}/theme.css`)).status, 404);
  assert.equal((await fetch(`${base}/`)).status, 200);
});

test('no own theme: the page is served as is and /theme.css is 404', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const html = await (await fetch(`${base}/`)).text();
  assert.equal(html, await readFile(new URL('../public/index.html', import.meta.url), 'utf8'));
  assert.equal((await fetch(`${base}/theme.css`)).status, 404);
});

test('a column emptied from the board stays (saved to .markanban.yml); others stay zero-config', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  // Columns known only from card statuses (cards written by hand, no config file).
  await writeFile(path.join(dir, 'a.md'), '---\nstatus: Todo\n---\n# A\n');
  await writeFile(path.join(dir, 'b.md'), '---\nstatus: Todo\n---\n# B\n');
  await writeFile(path.join(dir, 'c.md'), '---\nstatus: Review\n---\n# C\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const patch = (name: string, body: unknown) =>
    fetch(`${base}/api/cards/${name}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const columns = async () => (await (await fetch(`${base}/api/board`)).json()).columns.map((c: { key: string | null }) => c.key);
  const config = () => readFile(path.join(dir, '.markanban.yml'), 'utf8').catch(() => null);

  // Todo still has B: nothing would disappear, so no config file is created.
  await patch('a.md', { fields: { status: 'Doing' } });
  assert.equal(await config(), null);

  // Moving the last card out of Todo keeps Todo, in place and empty.
  await patch('b.md', { fields: { status: 'Doing' } });
  assert.deepEqual(await columns(), ['Todo', 'Doing', 'Review']);
  assert.match(String(await config()), /columns: \[ Todo, Doing, Review \]/);

  // Archiving the last card in a column keeps it too.
  await patch('c.md', { archive: true });
  assert.deepEqual(await columns(), ['Todo', 'Doing', 'Review']);
});

test('card order: the browser says where, the server ranks, sorts and never logs rank', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'a.md'), '---\nstatus: todo\nrank: 1000\n---\n# A\n');
  await writeFile(path.join(dir, 'b.md'), '---\nstatus: todo\nrank: 2000\n---\n# B\n');
  await writeFile(path.join(dir, 'c.md'), '---\nstatus: todo\n---\n# C\n');
  await writeFile(path.join(dir, 'd.md'), '---\nstatus: doing\n---\n# D\n');
  await writeFile(path.join(dir, 'e.md'), '---\nstatus: doing\nrank: oops\n---\n# E\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const patch = (name: string, body: unknown) =>
    fetch(`${base}/api/cards/${name}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const order = async (status: string) => (await (await fetch(`${base}/api/board`)).json()).cards
    .filter((c: { status: string }) => c.status === status).map((c: { name: string }) => c.name);
  const file = (name: string) => readFile(path.join(dir, name), 'utf8');

  assert.deepEqual(await order('todo'), ['a.md', 'b.md', 'c.md']);
  const board = await (await fetch(`${base}/api/board`)).json();
  assert.match(board.cards.find((c: { name: string }) => c.name === 'e.md').rankError, /rank must be a number/);

  // Move D into todo, above B: one write, halfway rank, status logged, rank not.
  assert.equal((await patch('d.md', { fields: { status: 'todo' }, place: { before: 'b.md' } })).status, 200);
  assert.deepEqual(await order('todo'), ['a.md', 'd.md', 'b.md', 'c.md']);
  assert.match(await file('d.md'), /^rank: 1500$/m);
  assert.match(await file('d.md'), /status: doing → todo\n$/);
  assert.doesNotMatch(await file('d.md'), /rank: .* →/);

  // A to the bottom: unranked C above the drop point gets a rank first, without a changelog.
  await patch('a.md', { place: { before: null } });
  assert.deepEqual(await order('todo'), ['d.md', 'b.md', 'c.md', 'a.md']);
  // (Cards without `created` also get it stamped on their first write, so a reorder can't reset their date.)
  const bare = async (name: string) => (await file(name)).replace(/^created: .*\n/m, '');
  assert.equal(await bare('c.md'), '---\nstatus: todo\nrank: 3000\n---\n# C\n');
  assert.equal(await bare('a.md'), '---\nstatus: todo\nrank: 4000\n---\n# A\n');
  assert.match(await file('c.md'), /^created: \d{4}-/m);

  // The next move fixes a broken rank.
  await patch('e.md', { place: { before: null } });
  assert.match(await file('e.md'), /^rank: 1000$/m);

  // Refusals: unknown target, a target in another column, a malformed place.
  assert.equal((await patch('b.md', { place: { before: 'zzz.md' } })).status, 400);
  assert.equal((await patch('b.md', { place: { before: 'e.md' } })).status, 400);
  assert.equal((await patch('b.md', { place: 'top' })).status, 400);
  assert.equal((await patch('b.md', { place: { before: 5 } })).status, 400);
  assert.deepEqual(await order('todo'), ['d.md', 'b.md', 'c.md', 'a.md']);
});

test('unreadable cards are skipped with a warning; editing keeps the card date', { skip: process.getuid?.() === 0 || process.platform === 'win32' } /* root reads anything; Windows ignores chmod */, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'ok.md'), 'fine');
  await writeFile(path.join(dir, 'locked.md'), 'secret');
  await chmod(path.join(dir, 'locked.md'), 0o000);
  t.after(() => chmod(path.join(dir, 'locked.md'), 0o600));
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const json = { 'content-type': 'application/json' };

  let board = await (await fetch(base + '/api/board')).json();
  assert.deepEqual(board.cards.map((c: { name: string }) => c.name), ['ok.md']);
  assert.match(board.warnings.join('\n'), /locked\.md.*could not be read/);

  const before = board.cards[0].created;
  await fetch(base + '/api/cards/ok.md', { method: 'PATCH', headers: json, body: JSON.stringify({ fields: { status: 'todo' } }) });
  board = await (await fetch(base + '/api/board')).json();
  assert.equal(board.cards[0].created, before.replace(/\.\d+Z$/, 'Z'));
  assert.match(await readFile(path.join(dir, 'ok.md'), 'utf8'), /created: /);
});

test('attachments: upload, list, log, serve safely, refuse cross-site and unsafe requests', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'fix-bug.md'), '# Fix bug\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const upload = (card: string, name: string, body: string, headers: Record<string, string> = { 'x-markanban': '1' }) =>
    fetch(`${base}/api/cards/${card}/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', headers, body });
  const get = (card: string, file: string) => fetch(`${base}/api/cards/${card}/attachments/${encodeURIComponent(file)}`);

  let res = await upload('fix-bug.md', 'shot.png', 'PNG');
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { name: 'shot.png' });
  assert.deepEqual(await (await upload('fix-bug.md', 'shot.png', 'PNG2')).json(), { name: 'shot-2.png' });
  await upload('fix-bug.md', 'page.html', '<script>alert(1)</script>');
  assert.match(await readFile(path.join(dir, 'fix-bug.md'), 'utf8'), /tester attachment: added shot\.png\n.*attachment: added shot-2\.png\n/);

  const board = await (await fetch(`${base}/api/board`)).json();
  assert.deepEqual(board.cards[0].attachments, ['page.html', 'shot-2.png', 'shot.png']);

  // Images show inline; anything else downloads; nothing can run script on this origin.
  res = await get('fix-bug.md', 'shot.png');
  assert.equal(await res.text(), 'PNG');
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.match(String(res.headers.get('content-disposition')), /^inline/);
  res = await get('fix-bug.md', 'page.html');
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(String(res.headers.get('content-disposition')), /^attachment; filename\*=UTF-8''page\.html/);
  for (const r of [res, await get('fix-bug.md', 'shot.png')]) {
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('content-security-policy'), 'sandbox');
  }
  assert.equal((await get('fix-bug.md', 'missing.png')).status, 404);
  assert.equal((await get('fix-bug.md', '..%2Ffix-bug.md')).status, 400);

  // Refusals: no custom header (a cross-site form can't send one), unknown card, too large.
  assert.equal((await upload('fix-bug.md', 'x.txt', 'x', { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await upload('missing.md', 'x.txt', 'x')).status, 404);
  assert.equal((await upload('fix-bug.md', '', 'x')).status, 400);
  const tooLarge = await new Promise<number | undefined>((resolve) => {
    const req = http.request(`${base}/api/cards/fix-bug.md/attachments?name=big.bin`, { method: 'POST', headers: { 'x-markanban': '1', 'content-length': String(60_000_000) } },
      (r) => { r.resume(); resolve(r.statusCode); });
    req.on('error', () => resolve(413)); // the server may hang up before the body is sent
    req.end();
  });
  assert.equal(tooLarge, 413);
  assert.deepEqual((await readdir(path.join(dir, 'fix-bug'))).sort(), ['page.html', 'shot-2.png', 'shot.png']);
});

test('attachments: the upload is kept even if the changelog line cannot be written', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  const broken = '---\nstatus: [oops\n---\n# Broken\n';
  await writeFile(path.join(dir, 'broken.md'), broken);
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/api/cards/broken.md/attachments?name=a.txt`, { method: 'POST', headers: { 'x-markanban': '1' }, body: 'keep me' });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.name, 'a.txt');
  assert.match(data.warning, /a\.txt was saved, but .*changelog/);
  assert.equal(await readFile(path.join(dir, 'broken', 'a.txt'), 'utf8'), 'keep me');
  assert.equal(await readFile(path.join(dir, 'broken.md'), 'utf8'), broken);
});

test('lanes: cards in folders, moved by the board with their attachments, never over another card', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await mkdir(path.join(dir, 'frontend'));
  await mkdir(path.join(dir, 'backend'));
  await writeFile(path.join(dir, 'top.md'), '---\nstatus: todo\n---\n# Top\n');
  await writeFile(path.join(dir, 'frontend', 'a.md'), '---\nstatus: todo\nrank: 1000\n---\n# A\n');
  await writeFile(path.join(dir, 'frontend', 'b.md'), '---\nstatus: doing\n---\n# B\n');
  await writeFile(path.join(dir, 'backend', 'a.md'), '---\nstatus: todo\n---\n# Other A\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const patch = (name: string, body: unknown) =>
    fetch(`${base}/api/cards/${encodeURIComponent(name)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const getBoard = async () => (await fetch(`${base}/api/board`)).json();

  let board = await getBoard();
  assert.deepEqual(board.lanes, [null, 'backend', 'frontend']);
  assert.deepEqual(board.cards.map((c: { name: string; lane: string | null }) => [c.name, c.lane]).sort(),
    [['backend/a.md', 'backend'], ['frontend/a.md', 'frontend'], ['frontend/b.md', 'frontend'], ['top.md', null]]);
  assert.equal(board.columns.find((c: { key: string }) => c.key === 'todo').count, 3, 'the WIP count covers every lane');

  // Editing a lane card works like any other card.
  assert.equal((await patch('frontend/b.md', { fields: { status: 'review' } })).status, 200);
  assert.match(await readFile(path.join(dir, 'frontend', 'b.md'), 'utf8'), /status: doing → review\n$/);

  // A lane move: file and attachments move, logged, placed in the target cell.
  await mkdir(path.join(dir, 'top'));
  await writeFile(path.join(dir, 'top', 'shot.png'), 'png');
  let res = await patch('top.md', { lane: 'frontend', fields: { status: 'todo' }, place: { before: 'frontend/a.md' } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { name: 'frontend/top.md' });
  const moved = await readFile(path.join(dir, 'frontend', 'top.md'), 'utf8');
  assert.match(moved, /tester lane: \(none\) → frontend\n$/);
  assert.match(moved, /rank: 0/, 'placed above frontend/a.md');
  assert.equal(await readFile(path.join(dir, 'frontend', 'top', 'shot.png'), 'utf8'), 'png');
  board = await getBoard();
  assert.deepEqual(board.lanes, ['backend', 'frontend'], 'no top-level cards left: no unnamed lane');

  // Refused: same file name in the target lane, a lane that doesn't exist, an unsafe lane name.
  res = await patch('frontend/a.md', { lane: 'backend' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /backend already has a\.md/);
  assert.equal((await patch('frontend/a.md', { lane: 'nowhere' })).status, 400);
  assert.equal((await patch('frontend/a.md', { lane: '..' })).status, 400);
  assert.equal((await patch('frontend/a.md', { lane: 5 })).status, 400);
  assert.match(await readFile(path.join(dir, 'backend', 'a.md'), 'utf8'), /Other A/, 'nothing overwritten');

  // Back to the top level.
  res = await patch('frontend/b.md', { lane: null });
  assert.deepEqual(await res.json(), { name: 'b.md' });
  assert.match(await readFile(path.join(dir, 'b.md'), 'utf8'), /lane: frontend → \(none\)\n$/);

  // New cards never take a name whose folder holds files: frontend.md would swallow the lane.
  res = await fetch(`${base}/api/cards`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ heading: 'Frontend' }) });
  assert.deepEqual(await res.json(), { name: 'frontend-2.md' });
});

test('API: stats are computed by the server from the changelogs', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const json = (method: string, url: string, body?: unknown) =>
    fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());

  await json('POST', '/api/cards', { heading: 'Bug', status: 'todo' });
  await json('PATCH', '/api/cards/bug.md', { fields: { status: 'doing', type: 'bug' } });
  await json('PATCH', '/api/cards/bug.md', { fields: { status: 'done' } });
  await json('POST', '/api/cards', { heading: 'Chore', status: 'doing' });

  const all = await json('GET', '/api/stats');
  assert.deepEqual([all.start, all.end], ['doing', 'done']);
  assert.deepEqual(all.leadTime.points.map((p: { name: string }) => p.name), ['bug.md']);
  assert.equal(all.wip.columns.find((c: { label: string }) => c.label === 'doing').counts.at(-1), 1);
  assert.equal((await json('GET', '/api/stats?type=')).leadTime.points.length, 0, 'type= means cards without a type');
  assert.equal((await json('GET', '/api/stats?type=bug')).leadTime.points.length, 1);
  assert.match((await json('GET', '/api/stats?start=nope')).warnings[0], /nope/);
  const created = await json('GET', '/api/stats?created=1');
  assert.equal(created.fromCreated, true);
  assert.deepEqual(created.leadTime.points.map((p: { name: string }) => p.name), ['bug.md'], 'created on the board: card: created counts');
});

test('hardening: bad encoding, control characters and broken config give 400, not 500', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'a.md'), '# A\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const base = `http://localhost:${port}`;
  const json = { 'content-type': 'application/json' };
  const noLeak = (body: { error: string }) => assert.ok(!body.error.includes(dir), 'no absolute path in the error');

  for (const [method, url] of [['PATCH', '/api/cards/%E0.md'], ['POST', '/api/cards/%E0.md/attachments?name=x'], ['GET', '/api/cards/a.md/attachments/%E0']]) {
    const res = await fetch(base + url, { method, headers: { ...json, 'x-markanban': '1' }, body: method === 'GET' ? undefined : '{}' });
    assert.equal(res.status, 400, `${method} ${url}`);
    noLeak(await res.json());
  }
  for (const url of ['/api/cards/a.md/attachments/a%00.png']) {
    const res = await fetch(base + url);
    assert.equal(res.status, 400, url);
    noLeak(await res.json());
  }

  const broken = 'columns: [unclosed\n  : :\n';
  await writeFile(path.join(dir, '.markanban.yml'), broken);
  const res = await fetch(`${base}/api/config/columns`, { method: 'PUT', headers: json, body: JSON.stringify({ columns: ['a'] }) });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /not valid YAML/);
  noLeak(body);
  assert.equal(await readFile(path.join(dir, '.markanban.yml'), 'utf8'), broken, 'config left untouched');
});

test('Host check: only localhost, 127.0.0.1 and [::1] are answered', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const status = (host?: string) => new Promise<number | undefined>((resolve, reject) =>
    http.get({ host: '127.0.0.1', port, path: '/api/board', headers: host === undefined ? {} : { host }, setHost: false },
      (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  for (const host of ['localhost.evil.com', '127.0.0.1.nip.io']) assert.equal(await status(host), 403, host);
  assert.notEqual(await status(undefined), 200, 'no Host header is refused (Node itself answers 400)');
  for (const host of [`[::1]:${port}`, `localhost:${port}`, `127.0.0.1:${port}`]) assert.equal(await status(host), 200, host);
});

test('refusals: non-JSON writes are 415, uploads need X-Markanban: 1, missing cards are 404 for lane and place', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'a.md'), '# A\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const send = (method: string, url: string, body: unknown, headers: Record<string, string>) =>
    fetch(base + url, { method, headers, body: JSON.stringify(body) }).then((r) => r.status);
  const text = { 'content-type': 'text/plain' };
  const json = { 'content-type': 'application/json' };

  assert.equal(await send('POST', '/api/cards', { heading: 'x' }, text), 415);
  assert.equal(await send('PUT', '/api/config/columns', { columns: ['a'] }, text), 415);
  const upload = (headers: Record<string, string>) => fetch(`${base}/api/cards/a.md/attachments?name=x.txt`, { method: 'POST', headers, body: 'x' }).then((r) => r.status);
  assert.equal(await upload({ 'x-markanban': '0' }), 403);
  assert.equal(await upload({}), 403);
  assert.equal(await send('PATCH', '/api/cards/missing.md', { lane: null }, json), 404);
  assert.equal(await send('PATCH', '/api/cards/missing.md', { place: { before: null } }, json), 404);
  assert.deepEqual(await readdir(dir), ['a.md']);
});

test('API: a body edit from a stale copy is refused (409) with the current body; other changes never conflict', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'a.md'), '---\nstatus: todo\n---\n# A\n\nOriginal\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const call = (method: string, url: string, body?: unknown) =>
    fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const card = async () => (await (await call('GET', '/api/board')).json()).cards.find((c: { name: string }) => c.name === 'a.md');

  const opened = await card(); // the dialog opens here
  assert.equal(typeof opened.bodyVersion, 'string');
  // Comments, field changes and moves don't touch the body, so they don't make the dialog's copy stale.
  await call('PATCH', '/api/cards/a.md', { comment: 'Hi' });
  await call('PATCH', '/api/cards/a.md', { fields: { status: 'doing' } });
  assert.equal((await card()).bodyVersion, opened.bodyVersion);
  // Someone edits the body in the folder while the dialog is open.
  const file = path.join(dir, 'a.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace('Original', 'Theirs'));
  const before = await readFile(file, 'utf8');

  const res = await call('PATCH', '/api/cards/a.md', { body: '# A\n\nMine\n', fields: { assignee: 'me' }, bodyVersion: opened.bodyVersion });
  assert.equal(res.status, 409);
  const data = await res.json();
  assert.match(data.error, /changed/);
  assert.match(data.current.body, /Theirs/);
  assert.equal(await readFile(file, 'utf8'), before, 'nothing written, fields included');

  // Saving on top of their version, knowingly, works.
  assert.equal((await call('PATCH', '/api/cards/a.md', { body: '# A\n\nMine\n', bodyVersion: data.current.bodyVersion })).status, 200);
  assert.match(await readFile(file, 'utf8'), /\nMine\n[\s\S]*body: edited/);
  // Same text as on disk: nothing to lose, no conflict.
  assert.equal((await call('PATCH', '/api/cards/a.md', { body: '# A\n\nMine\n', bodyVersion: 'stale' })).status, 200);
});

test('API: concurrent changes to one card are applied one after another, none lost', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'markanban-'));
  await writeFile(path.join(dir, 'a.md'), '# A\n');
  const server = createServer(createStorage(dir), 'tester');
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const comment = (text: string) => fetch(`${base}/api/cards/a.md`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ comment: text }) });
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => comment(`c${i}`)));
  assert.deepEqual(results.map((r) => r.status), Array(8).fill(200));
  const text = await readFile(path.join(dir, 'a.md'), 'utf8');
  for (let i = 0; i < 8; i++) assert.match(text, new RegExp(`\\nc${i}\\n`));
});
