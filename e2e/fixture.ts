import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});

const CARDS: Record<string, string> = {
  'alpha.md': '---\nstatus: todo\ntype: bug\n---\n# Alpha\n\nFirst body.\n',
  'beta.md': '---\nstatus: doing\ntype: feature\n---\n# Beta\n\nSecond body.\n',
  'gamma.md': '---\nstatus: done\n---\n# Gamma\n',
  'loose.md': '# Loose\n\nNo front-matter at all.\n', // no status: lands in "No status"
};

interface Fixtures { cliArgs: string[]; board: { dir: string; url: string; file: (name: string) => string }; page: import('@playwright/test').Page; allowConsole: (pattern: RegExp) => void; allowed: RegExp[] }

export const test = base.extend<Fixtures>({
  // Extra flags for the board's CLI, per test file or describe: test.use({ cliArgs: ['--theme', …] }).
  cliArgs: [[], { option: true }],
  board: async ({ cliArgs }, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'markanban-e2e-'));
    for (const [name, text] of Object.entries(CARDS)) await writeFile(path.join(dir, name), text);
    const port = await freePort();
    const server = spawn(process.execPath, ['src/cli.ts', dir, '--port', String(port), '--no-open', '--user', 'e2e', ...cliArgs], { stdio: 'ignore' });
    const url = `http://localhost:${port}`;
    try {
      await expect(async () => {
        if (server.exitCode !== null) throw new Error('server exited');
        expect((await fetch(`${url}/api/board`)).ok).toBe(true);
      }).toPass({ timeout: 15_000 });
      await use({ dir, url, file: (name) => path.join(dir, name) });
    } finally {
      server.kill();
      await rm(dir, { recursive: true, force: true });
    }
  },
  // Every test fails on a page error or console error.
  // Depending on board tears the page down first, so the server stopping can't log a dropped event stream.
  // Console errors a test expects (an aborted request, a 409 the browser logs itself).
  allowed: async ({}, use) => { await use([]); },
  allowConsole: async ({ allowed }, use) => { await use((pattern) => { allowed.push(pattern); }); },
  page: async ({ page, board: _board, allowed }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await use(page);
    await page.goto('about:blank');
    expect(errors.filter((e) => !allowed.some((re) => re.test(e)))).toEqual([]);
  },
});

export { expect };
