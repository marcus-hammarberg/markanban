import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const CLI = path.join(import.meta.dirname, 'cli.ts');
const TIMEOUT = 15_000;

type Run = { child: ChildProcess; out: () => string; err: () => string; exit: Promise<number | null> };

// Spawn the CLI without a shell; the timer kills a hung child so it can't stall the suite.
function start(args: string[], env: Record<string, string> = {}): Run {
  const child = spawn(process.execPath, [CLI, '--no-open', ...args], { env: { ...process.env, MARKANBAN_USER: '', ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const timer = setTimeout(() => child.kill(), TIMEOUT);
  const exit = new Promise<number | null>((resolve) => child.on('close', (code) => { clearTimeout(timer); resolve(code); }));
  return { child, out: () => out, err: () => err, exit };
}

// For commands that exit by themselves.
async function run(args: string[], env?: Record<string, string>) {
  const r = start(args, env);
  const code = await r.exit;
  return { code, out: r.out(), err: r.err() };
}

async function tmp(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'markanban-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function freePort() {
  const s = net.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

// Run a server until it prints its URL; killed when the test ends.
async function serve(t: { after: (fn: () => Promise<void>) => void }, args: string[], env?: Record<string, string>) {
  const port = await freePort();
  const r = start([...args, '--port', String(port)], env);
  t.after(async () => { r.child.kill(); await r.exit; });
  for (let i = 0; i < TIMEOUT / 50 && !r.out().includes(`localhost:${port}`) && r.child.exitCode === null; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { r, port, base: `http://127.0.0.1:${port}` };
}

const exists = async (p: string) => (await stat(p).catch(() => null)) !== null;

test('serving: prints the URL and answers on 127.0.0.1', async (t) => {
  const dir = await tmp(t);
  const { r, port, base } = await serve(t, [dir]);
  assert.match(r.out(), new RegExp(`http://localhost:${port}`));
  assert.equal((await fetch(`${base}/api/board`)).status, 200);
});

test('--port that is not a number from 1 to 65535 exits 1 with a message', async () => {
  for (const bad of ['abc', '70000']) {
    const { code, err } = await run(['--port', bad]);
    assert.equal(code, 1, bad);
    assert.match(err, new RegExp(`Invalid --port: ${bad}`));
  }
});

test('port already in use exits 1 and suggests another', async (t) => {
  const dir = await tmp(t);
  const { port } = await serve(t, [dir]);
  const { code, err } = await run([dir, '--port', String(port)]);
  assert.equal(code, 1);
  assert.match(err, new RegExp(`Port ${port} is in use. Try --port ${port + 1}`));
});

test('unknown flag: one-line error with the usage hint, exit 1, no stack trace', async () => {
  const { code, err } = await run(['--bogus']);
  assert.equal(code, 1);
  assert.match(err, /--bogus/);
  assert.match(err, /--help/);
  assert.equal(err.trim().split('\n').length, 1);
  assert.doesNotMatch(err, /\n\s+at /);
});

test('--theme: a file that cannot be a theme exits 1 with one line, before creating the board folder', async (t) => {
  const dir = await tmp(t);
  const board = path.join(dir, 'board');
  await writeFile(path.join(dir, 'dark.css'), '');
  for (const [file, message] of [['missing.css', /Theme file not found: .*missing\.css/], ['dark.css', /"dark" is a built-in theme/]] as const) {
    const { code, err } = await run([board, '--theme', path.join(dir, file)]);
    assert.equal(code, 1, file);
    assert.match(err, message, file);
    assert.equal(err.trim().split('\n').length, 1, file);
  }
  assert.equal(await exists(board), false);
});

test('--theme: the theme is served at /theme.css and named in the page', async (t) => {
  const dir = await tmp(t);
  const theme = path.join(dir, 'retro.css');
  await writeFile(theme, ':root[data-theme="retro"] { --bg: #000; }\n');
  const { base } = await serve(t, [dir, '--theme', theme]);
  assert.equal(await (await fetch(`${base}/theme.css`)).text(), ':root[data-theme="retro"] { --bg: #000; }\n');
  assert.match(await (await fetch(`${base}/`)).text(), /data-cli-theme="retro"/);
});

test('a missing board folder is created when serving', async (t) => {
  const dir = path.join(await tmp(t), 'new-board');
  const { r } = await serve(t, [dir]);
  assert.match(r.out(), /Created new board folder/);
  assert.ok((await stat(dir)).isDirectory());
});

test('a path to a file is "Not a folder", exit 1', async (t) => {
  const file = path.join(await tmp(t), 'file.md');
  await writeFile(file, 'x');
  const { code, err } = await run([file]);
  assert.equal(code, 1);
  assert.match(err, /Not a folder/);
});

// Make a change through the API and return the card file's text.
async function moveCardAs(t: Parameters<typeof tmp>[0], args: string[], env?: Record<string, string>) {
  const dir = await tmp(t);
  const { base } = await serve(t, [dir, ...args], env);
  const call = (method: string, url: string, body: object) =>
    fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await call('POST', '/api/cards', { heading: 'Fix bug', status: 'todo' })).status, 201);
  assert.equal((await call('PATCH', '/api/cards/fix-bug.md', { fields: { status: 'doing' } })).status, 200);
  return readFile(path.join(dir, 'fix-bug.md'), 'utf8');
}

test('--user: spaces become underscores in the changelog', async (t) => {
  assert.match(await moveCardAs(t, ['--user', 'a b']), / a_b status: todo → doing\n$/);
});

test('without --user, MARKANBAN_USER is the changelog name', async (t) => {
  assert.match(await moveCardAs(t, [], { MARKANBAN_USER: 'env user' }), / env_user status: todo → doing\n$/);
});

test('--export: a missing board folder exits 1 and creates nothing', async (t) => {
  const base = await tmp(t);
  const dir = path.join(base, 'nope');
  const out = path.join(base, 'out.json');
  const { code, err } = await run([dir, '--export', out]);
  assert.equal(code, 1);
  assert.match(err, /Not a board folder/);
  assert.deepEqual(await readdir(base), []);
});

test('--export: an empty board writes [] and a newline, overwriting an existing file', async (t) => {
  const base = await tmp(t);
  const dir = path.join(base, 'board');
  await mkdir(dir);
  const out = path.join(base, 'out.json');
  await writeFile(out, 'old contents');
  const { code, out: stdout } = await run([dir, '--export', out]);
  assert.equal(code, 0);
  assert.equal(await readFile(out, 'utf8'), '[]\n');
  assert.equal(stdout.trim(), `Exported 0 rows from 0 cards to ${out}`);
});

test('--export: summary counts rows and cards, singular and plural, and cards left out', async (t) => {
  const base = await tmp(t);
  const dir = path.join(base, 'board');
  await mkdir(dir);
  const out = path.join(base, 'out.json');
  const log = (...lines: string[]) => `# Card\n\n## Changelog\n\n${lines.map((l) => `- ${l}\n`).join('')}`;
  await writeFile(path.join(dir, 'one.md'), log('2026-11-02T08:00:00Z m status: todo → doing'));
  await writeFile(path.join(dir, 'unlogged.md'), '# Never moved\n');

  let res = await run([dir, '--export', out]);
  assert.equal(res.out.trim(), `Exported 1 row from 1 card to ${out} (1 card without logged moves left out)`);
  assert.deepEqual(JSON.parse(await readFile(out, 'utf8')).map((r: { issue_key: string }) => r.issue_key), ['one']);

  await writeFile(path.join(dir, 'two.md'), log('2026-11-02T08:00:00Z m card: created', '2026-11-03T08:00:00Z m status: todo → doing'));
  await writeFile(path.join(dir, 'unlogged2.md'), '# Never moved either\n');
  res = await run([dir, '--export', out]);
  assert.equal(res.out.trim(), `Exported 3 rows from 2 cards to ${out} (2 cards without logged moves left out)`);
});

test('--export: an unwritable output path exits 1', async (t) => {
  const base = await tmp(t);
  const dir = path.join(base, 'board');
  await mkdir(dir);
  const out = path.join(base, 'is-a-folder');
  await mkdir(out);
  const { code, err } = await run([dir, '--export', out]);
  assert.equal(code, 1);
  assert.match(err, /Could not write/);
  assert.ok(!(await exists(path.join(out, 'x'))));
});
