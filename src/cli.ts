#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createStorage } from './storage.ts';
import { checkTheme, createServer, type Theme } from './server.ts';
import { CONFIG_FILE, parseConfig } from './board.ts';
import { parseCard } from './card.ts';
import { statsExport } from './stats.ts';

const parse = () => parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', default: '4242' },
    user: { type: 'string' },
    'no-open': { type: 'boolean', default: false },
    export: { type: 'string' },
    theme: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
let args: ReturnType<typeof parse>;
try { args = parse(); } catch (e) {
  // A typo'd flag is a user error, not a crash: one line, no stack trace.
  console.error(`${(e as Error).message.split('.')[0]}. Try --help`);
  process.exit(1);
}
const { values, positionals } = args;

if (values.help) {
  console.log(`Usage: markanban [folder] [--port 4242] [--user name] [--theme file.css] [--no-open] [-h|--help]
       markanban [folder] --export stats.json

  folder      Folder of markdown cards, created if missing (default: current folder)
  --user      Name written in changelogs (default: $MARKANBAN_USER, then OS user)
  --theme     Your own theme: one CSS file, named after its file (see README: Create your own theme)
  --export    Write the board's status history as Statsinator JSON to a file, then exit`);
  process.exit(0);
}

const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid --port: ${values.port} (use a number from 1 to 65535)`);
  process.exit(1);
}

const folder = positionals[0] ?? '.';

// Checked before anything else happens, so a typo'd theme never creates a board folder.
let theme: Theme | undefined;
if (values.theme !== undefined) {
  try {
    theme = { name: checkTheme(values.theme), file: path.resolve(values.theme) };
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

if (values.export !== undefined) {
  // Stats export: read-only, so a missing folder is a typo, not a new board.
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`Not a board folder: ${folder}`);
    process.exit(1);
  }
  const storage = createStorage(folder);
  const config = parseConfig((await storage.read(CONFIG_FILE)) ?? '');
  const { files, unreadable } = await storage.list();
  for (const u of unreadable) console.error(`Skipped ${u.name}: ${u.message}`);
  const rows = statsExport(files.map((f) => parseCard(f.text, f)), config.noStatusColumn);
  try {
    writeFileSync(values.export, `${JSON.stringify(rows, null, 2)}\n`);
  } catch (e) {
    console.error(`Could not write ${values.export}: ${(e as Error).message}`);
    process.exit(1);
  }
  const exported = new Set(rows.map((r) => r.issue_key)).size;
  const left = files.length - exported;
  const n = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
  console.log(`Exported ${n(rows.length, 'row')} from ${n(exported, 'card')} to ${values.export}${left ? ` (${n(left, 'card')} without logged moves left out)` : ''}`);
  process.exit(0);
}
const existing = statSync(folder, { throwIfNoEntry: false });
if (!existing) {
  // Zero setup: a new board is just a new folder. Say so, so a typo doesn't go unnoticed.
  try {
    mkdirSync(folder, { recursive: true });
    console.log(`Created new board folder: ${folder}`);
  } catch (e) {
    console.error(`Could not create folder ${folder}: ${(e as Error).message}`);
    process.exit(1);
  }
} else if (!existing.isDirectory()) {
  console.error(`Not a folder: ${folder}`);
  process.exit(1);
}

const osUser = () => { try { return os.userInfo().username; } catch { return 'unknown'; } };
// One token, so changelog lines stay "<ts> <who> <field>: …".
const user = (values.user || process.env.MARKANBAN_USER || osUser()).trim().replace(/\s+/g, '_');

const storage = createStorage(folder);
const server = createServer(storage, user, theme);

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Try --port ${port + 1}` : e.message);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}`;
  console.log(`Markanban: ${storage.dir}\n  ${url}  (as ${user})`);
  if (!values['no-open']) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    spawn(cmd, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
});
