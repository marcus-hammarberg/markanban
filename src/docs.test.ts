import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');

// Local links and images (markdown and <img src>) in the repo's markdown files must point at files that exist (e.g. README screenshots).
test('local links in the markdown docs point at existing files', () => {
  const broken: string[] = [];
  for (const doc of readdirSync(root).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(path.join(root, doc), 'utf8').replace(/```[\s\S]*?```|`[^`\n]*`/g, '');
    for (const [, link, src] of text.matchAll(/\]\(([^)\s]+)\)|src="([^"]+)"/g)) {
      const target = link ?? src;
      if (/^([a-z]+:|#)/i.test(target)) continue; // web, mailto and in-page links
      const file = decodeURI(target.split('#')[0]);
      if (!existsSync(path.join(root, file))) broken.push(`${doc}: ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});
