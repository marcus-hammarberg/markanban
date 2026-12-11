import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from './fixture.ts';

const column = (page: import('@playwright/test').Page, title: string) =>
  page.locator('section.column').filter({ has: page.locator('.column-head .title', { hasText: new RegExp(`^${title}$`) }) });

test('board loads with cards in their status columns', async ({ page, board }) => {
  await page.goto(board.url);
  await expect(column(page, 'todo').getByText('Alpha')).toBeVisible();
  await expect(column(page, 'doing').getByText('Beta')).toBeVisible();
  await expect(column(page, 'done').getByText('Gamma')).toBeVisible();
  // SPEC: a card without status goes to the "No status" column.
  await expect(column(page, 'No status').getByText('Loose')).toBeVisible();
});

test('dragging a card to another column writes status and changelog', async ({ page, board }) => {
  await page.goto(board.url);
  await column(page, 'todo').getByText('Alpha').dragTo(column(page, 'done'));
  await expect(column(page, 'done').getByText('Alpha')).toBeVisible();
  await expect(async () => {
    const text = await readFile(board.file('alpha.md'), 'utf8');
    expect(text).toMatch(/^status: done$/m);
    expect(text).toMatch(/^- \S+ e2e status: todo → done$/m);
  }).toPass();
});

test('editing the body in the dialog saves it and logs body: edited', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('Beta').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Body').fill('# Beta\n\nEdited by e2e.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(async () => {
    const text = await readFile(board.file('beta.md'), 'utf8');
    expect(text).toContain('Edited by e2e.');
    expect(text).not.toContain('Second body.');
    expect(text).toMatch(/^- \S+ e2e body: edited$/m);
  }).toPass();
});

test('adding a comment writes a Comments section', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('Alpha').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Comments', { exact: false }).first().click();
  await dialog.getByLabel('New comment').fill('Hello from e2e');
  await dialog.getByRole('button', { name: 'Add comment' }).click();
  await expect(dialog.getByText('Hello from e2e')).toBeVisible();
  await expect(async () => {
    const text = await readFile(board.file('alpha.md'), 'utf8');
    expect(text).toMatch(/^## Comments$/m);
    expect(text).toContain('Hello from e2e');
  }).toPass();
});

test('a change on disk shows up without reload', async ({ page, board }) => {
  await page.goto(board.url);
  await expect(column(page, 'todo').getByText('Alpha')).toBeVisible();
  await writeFile(board.file('alpha.md'), '---\nstatus: doing\ntype: bug\n---\n# Alpha renamed\n');
  await expect(column(page, 'doing').getByText('Alpha renamed')).toBeVisible();
});

test('stats opens and remembers the chosen type across reload', async ({ page, board }) => {
  await page.goto(`${board.url}/#stats`);
  const stats = page.locator('#stats');
  await expect(stats).toBeVisible();
  await expect(stats.getByText('Lead time', { exact: true })).toBeVisible();
  await expect(stats.locator('svg').first()).toBeVisible();
  await stats.getByLabel('Type').selectOption('bug');
  await expect(stats.getByLabel('Type')).toHaveValue('bug');
  await page.reload();
  await expect(stats.getByLabel('Type')).toHaveValue('bug');
});

test('switching between the built-in themes raises no errors', async ({ page, board }) => {
  await page.goto(board.url);
  const theme = page.getByLabel('Theme');
  for (const mode of ['dark', 'light', 'whiteboard']) {
    await theme.selectOption(mode);
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
  }
});

// Editing conflicts (SPEC: Live updates & safe writes): the body changed in the folder while the dialog was open.
const theirs = (text: string) => text.replace('Second body.', 'Their body.');

test('body changed in the folder while editing: banner, their version, save mine anyway', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('Beta').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Body').fill('# Beta\n\nMy body.');
  await writeFile(board.file('beta.md'), theirs(await readFile(board.file('beta.md'), 'utf8')));
  const banner = dialog.getByRole('alert');
  await expect(banner).toContainText('changed in the folder while you were editing');
  await expect(dialog.getByLabel('Body')).toHaveValue('# Beta\n\nMy body.'); // my text is kept
  await banner.getByText('Show their version').click();
  await expect(banner.locator('pre')).toContainText('Their body.');
  await banner.getByRole('button', { name: 'Save mine anyway' }).click();
  await expect(async () => {
    const text = await readFile(board.file('beta.md'), 'utf8');
    expect(text).toContain('My body.');
    expect(text).toMatch(/^- \S+ e2e body: edited$/m);
  }).toPass();
});

test('discard mine and reload shows their body', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('Beta').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Body').fill('# Beta\n\nMy body.');
  await writeFile(board.file('beta.md'), theirs(await readFile(board.file('beta.md'), 'utf8')));
  await dialog.getByRole('button', { name: 'Discard mine and reload' }).click();
  await expect(dialog.getByLabel('Body')).toHaveValue('# Beta\n\nTheir body.');
  await expect(dialog.getByRole('alert')).toBeHidden();
});

test('an untouched body follows the folder without a banner', async ({ page, board }) => {
  await page.goto(board.url);
  await page.getByText('Beta').click();
  const dialog = page.getByRole('dialog');
  await writeFile(board.file('beta.md'), theirs(await readFile(board.file('beta.md'), 'utf8')));
  await expect(dialog.getByLabel('Body')).toHaveValue('# Beta\n\nTheir body.');
  await expect(dialog.getByRole('alert')).toBeHidden();
});

test('save without a live update first: the server refuses (409) and the banner appears, nothing written', async ({ page, board, allowConsole }) => {
  allowConsole(/ERR_FAILED|409 \(Conflict\)/);
  await page.route('**/api/events', (route) => route.abort()); // no live updates: only the 409 can tell
  await page.goto(board.url);
  await page.getByText('Beta').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Body').fill('# Beta\n\nMy body.');
  const changed = theirs(await readFile(board.file('beta.md'), 'utf8'));
  await writeFile(board.file('beta.md'), changed);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('changed in the folder');
  await expect(dialog.getByLabel('Body')).toHaveValue('# Beta\n\nMy body.');
  expect(await readFile(board.file('beta.md'), 'utf8')).toBe(changed);
});
