import { test, expect, type Page } from '@playwright/test';

async function createRoom(page: Page) {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
  await page.getByLabel('Your name').fill('Sam');
  await page.getByRole('button', { name: 'Create my room' }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
  return page.url();
}

test('room account hover offers signup through sign in and returns to the same room', async ({ page }) => {
  const url = await createRoom(page);
  await page.getByRole('button', { name: 'Account menu' }).hover();
  await expect(page.locator('.room-guest-options button')).toHaveText(['Sign in', 'Leave room']);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.getByRole('button', { name: /Back to INFLIX/ }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('button', { name: 'Dive IN' })).toBeVisible();
});

for (const mobile of [false, true]) {
  test(`signed-in account separates logout and room exit on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 360, height: 800 });
    await page.route('**/api/auth/me', route => route.fulfill({
      json: { user: { id: 'test', displayName: 'Sam', email: 'sam@example.test' } },
    }));
    const url = await createRoom(page);
    await expect(page.locator('.room-header .leave-button')).toHaveCount(0);
    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Leave room' }).click();
    await page.getByRole('button', { name: 'Stay a little longer' }).click();
    await expect(page).toHaveURL(url);
  });
}

test.describe('mobile room account and screenshots', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
  test('room account tap opens sign in without leaving', async ({ page }) => {
    const url = await createRoom(page);
    await page.getByRole('button', { name: 'Account menu' }).tap();
    await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await page.getByRole('button', { name: /Back to INFLIX/ }).tap();
    await expect(page).toHaveURL(url);
    await page.getByRole('button', { name: 'Account menu' }).tap();
    await page.getByRole('button', { name: 'Leave room', exact: true }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Leave room' }).tap();
    await expect(page).not.toHaveURL(url);
  });

  test('YouTube camera attaches a screenshot when display capture is unavailable', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    await createRoom(page);
    await page.getByRole('button', { name: 'Dive IN' }).tap();
    await page.getByLabel('Media link').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await page.getByLabel('Give it a title').fill('Test video');
    await page.getByRole('button', { name: 'Add to our queue' }).tap();
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach a saved screenshot' }).tap();
    await (await picker).setFiles({
      name: 'scene.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    });
    await expect(page.getByRole('button', { name: 'Remove attached image' }).first()).toBeVisible();
  });
});

test('desktop YouTube capture prefers the tab and stops sharing after one frame', async ({ page }) => {
  await createRoom(page);
  await page.getByRole('button', { name: 'Dive IN' }).click();
  await page.getByLabel('Media link').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
  await page.getByLabel('Give it a title').fill('Test video');
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async options => {
      const canvas = document.createElement('canvas');
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      const stream = canvas.captureStream(10);
      const track = stream.getVideoTracks()[0];
      track.onended = () => canvas.remove();
      Object.assign(window, { captureOptions: options, captureTrack: track });
      requestAnimationFrame(() => canvas.getContext('2d')!.fillRect(0, 0, innerWidth, innerHeight));
      return stream;
    };
  });
  await page.getByRole('button', { name: 'Capture current video frame' }).click();
  await expect(page.getByRole('button', { name: 'Remove attached image' }).first()).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'captureOptions'))).toMatchObject({
    audio: false, preferCurrentTab: true, video: { displaySurface: 'browser' },
  });
  expect(await page.evaluate(() => Reflect.get(window, 'captureTrack').readyState)).toBe('ended');
});
