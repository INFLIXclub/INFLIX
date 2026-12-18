import { test, expect, type Page } from '@playwright/test';

// Needs access to vimeo.com.
const shownTime = (page: Page) =>
  page
    .locator('.player-time')
    .innerText()
    .then((text) => {
      const [minutes, seconds] = text.split('/')[0].trim().split(':').map(Number);
      return minutes * 60 + seconds;
    });

test('a Vimeo link plays in its embedded player, in sync for everyone', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
  await page.getByLabel('Your name').fill('Asha');
  await page.getByRole('button', { name: 'Create my room' }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(page.url());
  await guest.getByLabel('Your name').fill('Bina');
  await guest.getByRole('button', { name: 'Let me in' }).click();

  await page.getByRole('button', { name: 'Dive IN' }).click();
  await page.getByLabel('Media link').fill('https://vimeo.com/1084537');
  // A site with its own player is always a video.
  await expect(page.getByLabel('Type')).toHaveCount(0);
  await page.getByLabel('Give it a title').fill('From Vimeo');
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  for (const p of [page, guest])
    await expect(p.locator('.embed-frame iframe')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => page.getByRole('slider', { name: 'Seek for everyone' }).getAttribute('max'), {
      timeout: 30_000,
    })
    .not.toBe('1');
  await page.getByRole('slider', { name: 'Seek for everyone' }).fill('20');
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  for (const p of [page, guest])
    await expect.poll(() => shownTime(p), { timeout: 40_000 }).toBeGreaterThan(22);
  expect(Math.abs((await shownTime(page)) - (await shownTime(guest)))).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Pause for everyone', exact: true }).click();
  const paused = await shownTime(guest);
  await guest.waitForTimeout(2500);
  expect(await shownTime(guest)).toBeLessThanOrEqual(paused + 1);
  await context.close();
});

test.describe('touch playback', () => {
  test.use({ isMobile: true, hasTouch: true });

  for (const [link, frame] of [
    ['https://www.xvideos.com/video.abc123/example', 'https://www.xvideos.com/embedframe/abc123'],
    ['https://m.redtube.com/123?ref=test', 'https://embed.redtube.net/?id=123'],
    ['https://www.redtube.net/318832021', 'https://embed.redtube.net/?id=318832021'],
    ['https://www.sunporno.com/v/123/example/', 'https://www.sunporno.com/embed/123?skin=skin-done'],
  ]) {
    test(`mobile embed shows 18+ until consent and has no Retry overlay for ${link}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      let requests = 0;
      await page.route(frame, route => {
        requests++;
        return route.fulfill({ contentType: 'text/html', body: 'Frame ready' });
      });
      await page.goto('/');
      await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
      await page.getByLabel('Your name').fill('Asha');
      await page.getByRole('button', { name: 'Create my room' }).click();
      await page.getByRole('button', { name: 'Dive IN' }).click();
      const input = page.getByLabel('Media link');
      const add = page.getByRole('button', { name: 'Add to our queue' });
      await input.fill(link);
      await expect(add).toBeDisabled();
      await page.getByLabel('Give it a title').fill('Embed test');
      await page.getByLabel(/Everyone in this room is 18/).check();
      await page.getByRole('button', { name: 'Add to our queue' }).click();
      const show = page.getByRole('button', { name: 'Show it', exact: true });
      await expect(show).toBeVisible();
      await expect(page.locator('.queue-art .queue-age-badge')).toHaveText('18+');
      await expect(page.locator('.queue-art img')).toHaveCount(0);
      await expect(page.locator('.queue-age-badge')).toBeVisible();
      expect(requests).toBe(0);
      await show.click();
      await expect.poll(() => requests).toBe(1);
      await expect(page.frameLocator('.plain-embed').getByText('Frame ready')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
      expect(page.context().pages()).toHaveLength(1);
      await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
      expect(requests).toBe(1);
    });
  }
});
