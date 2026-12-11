// Own theme (SPEC: Theming): the C64 example theme, loaded with --theme from the repo's themes/ folder.
import { expect, test } from './fixture.ts';

test.use({ cliArgs: ['--theme', 'themes/c64.css'] });

test('--theme: the own theme shows at once, joins the menu, and wins again at every load', async ({ page, board }) => {
  await page.goto(board.url);
  const html = page.locator('html');
  const theme = page.getByLabel('Theme');
  await expect(html).toHaveAttribute('data-theme', 'c64');
  await expect(theme).toHaveValue('c64');
  await expect(theme.locator('option').last()).toHaveText('c64');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(46, 44, 155)'); // the C64 blue: the file was served and applied

  // Switching works for the moment and is saved, but the flag wins at the next load.
  await theme.selectOption('dark');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'c64');
  await expect(theme).toHaveValue('c64');
});
