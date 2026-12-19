import { expect, test, type Page } from '@playwright/test';

async function enterRoom(page: Page) {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
  await page.getByLabel('Your name').fill('Light');
  await page.getByRole('button', { name: 'Create my room' }).click();
  await expect(page.locator('.world-button')).toBeVisible();
  return page.url();
}

const user = { id: 'world-viewer', email: 'viewer@example.test', displayName: 'Light' };
const destinations = ['Discovery', 'Requests', 'My Posts', 'Connections', 'My Profile'];

for (const width of [390, 1440]) {
  test(`World swaps with IZO without replacing the player at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route('**/api/auth/me', route => route.fulfill({ json: { ok: true, user } }));
    const url = await enterRoom(page);
    const player = await page.locator('.player-shell').elementHandle();
    const world = page.getByRole('button', { name: 'INFLIX World' });
    await page.getByLabel('Open IZO').click();
    await expect(page.locator('.inflix-ai.is-open')).toBeVisible();
    await world.click();
    await expect(page.locator('.inflix-ai')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'INFLIX World' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'World sections' });
    await expect(nav.getByRole('button')).toHaveText(destinations);
    for (const name of [...destinations].reverse()) {
      await nav.getByRole('button', { name }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await expect(nav.locator('[aria-current]')).toBeInViewport({ ratio: 0.95 });
    }
    await page.getByRole('button', { name: 'Back to World' }).click();
    await page.locator('.room-dock [title="Chat"]').click();
    await expect(page.getByLabel('Message your room')).toBeVisible();
    await expect(world).toHaveAttribute('aria-pressed', String(width > 640));
    if (width > 640) await world.click();
    else {
      await world.click();
      await expect(page.getByLabel('Message your room')).toBeHidden();
      await page.keyboard.press('Escape');
    }
    await expect(page.locator('.world-panel')).toHaveCount(0);
    expect(await player!.evaluate(el => el === document.querySelector('.player-shell') && !el.hasAttribute('inert'))).toBe(true);
    await expect(page).toHaveURL(url);
    await page.getByLabel('Open IZO').click();
    await expect(page.locator('.inflix-ai.is-open')).toBeVisible();
  });
}

test('World guest can cancel or sign in and return to the selected section', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: null } }));
  await page.route('**/api/auth/login', route => route.fulfill({ json: { ok: true, user } }));
  const url = await enterRoom(page);
  const identity = await page.evaluate(() => sessionStorage.getItem('inflix-identity'));
  await page.locator('.world-button').click();
  await page.locator('.world-nav').getByText('Requests').click();
  await page.getByRole('button', { name: /Back to INFLIX/ }).click();
  await expect(page.locator('.world-welcome')).toBeVisible();
  await page.locator('.world-nav').getByText('Connections').click();
  await page.locator('.auth-input[type=email]').fill(user.email);
  await page.locator('.auth-input[type=password]').fill('TestOnlyPass123!');
  await page.locator('.auth-submit').click();
  await expect(page.locator('.world-preview h2')).toHaveText('Connections');
  await expect(page).toHaveURL(url);
  expect(await page.evaluate(() => sessionStorage.getItem('inflix-identity'))).toEqual(identity);
});

test('World and room controls fit narrow phones and landscape', async ({ page }) => {
  await enterRoom(page);
  await page.locator('.world-button').click();
  await expect(page.locator('.world-welcome')).toBeVisible();
  for (const [width, height] of [[280,640], [320,568], [390,844], [844,390], [768,1024], [1440,900]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.world-button')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.room-dock')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.world-welcome')).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.locator('.world-nav').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});
