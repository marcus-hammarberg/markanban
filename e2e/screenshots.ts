// Retakes the README screenshots in docs/screenshots/ from a fresh demo board: npm run screenshots
import { chromium } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = '4299';
const url = `http://localhost:${PORT}`;
const out = path.join(import.meta.dirname, '..', 'docs', 'screenshots');
const dir = path.join(await mkdtemp(path.join(tmpdir(), 'markanban-shots-')), 'demo');

spawnSync(process.execPath, ['src/demo.ts', dir], { stdio: 'ignore' });
const server = spawn(process.execPath, ['src/cli.ts', dir, '--port', PORT, '--no-open', '--user', 'anna'], { stdio: 'inherit' });
const browser = await chromium.launch();
try {
  for (let i = 0; !(await fetch(`${url}/api/board`).then((r) => r.ok, () => false)); i++) {
    if (i > 50 || server.exitCode !== null) throw new Error(`board didn't start on port ${PORT}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  // Same shape (1680:1000) for every shot, so the README's side-by-side pair lines up.
  const shot = async (theme: string, name: string, width: number, stats = false) => {
    const page = await browser.newPage({ viewport: { width, height: Math.round((width * 1000) / 1680) }, deviceScaleFactor: 2 });
    await page.addInitScript((t) => localStorage.setItem('markanban-theme', t), theme);
    await page.goto(url);
    await page.waitForSelector('.card');
    if (stats) {
      await page.click('#stats-start');
      await page.waitForSelector('#stats:not([hidden]) svg');
    }
    await page.waitForTimeout(500); // let fonts and charts settle
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    await page.close();
  };
  await shot('light', 'board-light', 1680);
  await shot('whiteboard', 'board-whiteboard', 1680);
  await shot('dark', 'stats-dark', 1480, true);
  console.log(`Screenshots written to ${out}`);
} finally {
  await browser.close();
  server.kill();
  await rm(path.dirname(dir), { recursive: true, force: true });
}
