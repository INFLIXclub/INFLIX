import { test, expect, type Page } from '@playwright/test';

async function createRoom(page: Page) {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
  await page.getByLabel('Your name').fill('Sam');
  await page.getByRole('button', { name: 'Create my room' }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
  return page.url();
}

async function checkMenuPosition(page: Page) {
  await expect(page.locator('.account-menu-backdrop')).toHaveCSS('backdrop-filter', 'none');
  const button = await page.locator('.room-account-button').boundingBox();
  const menu = await page.locator('.account-menu').boundingBox();
  if (!button || !menu) throw new Error('Missing account menu or trigger');
  expect(menu.x + menu.width).toBeCloseTo(button.x + button.width, 0);
  expect(menu.y - button.y - button.height).toBeCloseTo(18, 0);
}

test('room account hover offers signup through sign in and returns to the same room', async ({ page }) => {
  const url = await createRoom(page);
  await page.getByRole('button', { name: 'Account menu' }).hover();
  await expect(page.locator('.room-guest-options button')).toHaveText(['Sign in', 'Install INFLIX', 'Leave room']);
  await checkMenuPosition(page);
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
    await checkMenuPosition(page);
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings.getByRole('button', { name: 'Change name' })).toBeVisible();
    await page.screenshot({path:test.info().outputPath('settings.png')});
    await settings.getByRole('button', { name: 'Log out' }).click();
    await page.getByRole('button', { name: 'Stay a little longer' }).click();
    await page.getByRole('button', { name: 'Account menu' }).click();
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

test('signed-in names prefill both entry forms and a rename reaches the other viewer', async ({ page, browser }) => {
  const viewer = await browser.newPage();
  try {
    const photo = 'https://lh3.googleusercontent.com/a/test-photo';
    await page.route(photo, route => route.abort());
    await viewer.route(photo, route => route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="20" fill="blue"/></svg>',
    }));
    for (const [client, displayName] of [[page, 'Sam'], [viewer, 'Lee']] as const) {
      await client.route('**/api/auth/me', route => route.fulfill({
        json: { user: { id: displayName, displayName, email: 'private@example.test', avatarUrl: client === page ? photo : null } },
      }));
    }
    await page.goto('/create');
    await expect(page.getByLabel('Your name')).toHaveValue('Sam');
    await page.getByRole('button', { name: 'Create my room' }).click();
    await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
    await viewer.goto(page.url());
    await expect(viewer.getByLabel('Your name')).toHaveValue('Lee');
    await viewer.getByRole('button', { name: 'Let me in' }).click();
    await viewer.locator('.room-dock [title="People"]').click();
    await expect(viewer.locator('.participant-row').filter({ hasText: 'Sam' })).toBeVisible();
    const avatar = viewer.locator('.participant-row').filter({ hasText: 'Sam' }).locator('img');
    await expect(avatar).toHaveAttribute('src', photo);
    await expect.poll(() => avatar.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await page.route('**/api/auth/display-name', route => route.fulfill({
      json: { user: { displayName: route.request().postDataJSON().name } },
    }));
    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.locator('.account-menu .account-menu-profile')).not.toContainText('@');
    await expect(page.locator('.account-menu-divider')).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Leave room' })).toHaveCSS('color', 'rgb(255, 100, 123)');
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Change name' }).click();
    await page.getByPlaceholder('Your name').fill('Alex Jay');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(viewer.locator('.participant-row').filter({ hasText: 'Alex Jay' })).toBeVisible();
  } finally {
    await viewer.close();
  }
});

test('entry hints rotate only in empty fields and respect reduced motion', async ({ page }) => {
  for (const [path, label, value] of [['create', 'Room name', 'Friday'], ['join', 'Room code', 'ABC234']]) {
    await page.setViewportSize({ width: path === 'create' ? 1440 : 360, height: 800 });
    await page.goto('/' + path);
    const field = page.getByLabel(label);
    const hints = page.locator('.entry-hints');
    await expect(hints).toBeVisible();
    await expect(hints.locator('span').first()).toHaveCSS('animation-name', 'entry-hint');
    await field.fill(value);
    await expect(hints).toBeHidden();
    await expect(field).toHaveValue(value);
    await field.clear();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(hints.locator('span').first()).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
});

for (const mobile of [true, false]) {
  test(`video layout, focus and profile photos on ${mobile ? 'mobile' : 'desktop'}`, async ({ browser }) => {
    const host = await browser.newPage({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 },
      hasTouch: mobile,
    });
    const guests: Page[] = [];
    const photo = 'https://lh3.googleusercontent.com/a/room-avatar';
    const add = async (name: string) => {
      const guest = await browser.newPage();
      guests.push(guest);
      await guest.route(photo, route => route.abort());
      await guest.goto(host.url());
      await guest.getByLabel('Your name').fill(name);
      await guest.getByRole('button', { name: 'Let me in' }).click();
    };
    try {
      await host.route('**/api/auth/me', route => route.fulfill({
        json: { user: { id: 'sam', displayName: 'Sam', avatarUrl: photo } },
      }));
      await host.route(photo, route => route.fulfill({
        contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>',
      }));
      await createRoom(host);
      const tab = (label: string) => host.locator(`.room-dock [title="${label}"]`).click();
      await tab('Chat');
      const chat = host.getByRole('textbox', { name: 'Message your room' });
      await chat.fill('Hello');
      await chat.press('Enter');
      await expect(host.locator('.chat-message img')).toBeVisible();
      await tab('Video');
      const solo = host.locator('.video-grid .person-tile');
      await expect(solo).toBeVisible();
      // Measure layout without the drawer's animated transform.
      const preview = await solo.evaluate(el => [el.offsetWidth, el.offsetHeight]);
      expect(preview[0]).toBeLessThanOrEqual(320);
      expect(preview[1]).toBeLessThanOrEqual(180);
      await add('Lee');
      await add('Kai');
      const grid = host.locator('.video-grid');
      const tiles = grid.locator('.person-tile');
      await expect(tiles).toHaveCount(3);
      await expect(grid.locator('.tile-avatar img')).toBeVisible();
      const boxes = () => tiles.evaluateAll(nodes => nodes.map(n => {
        const { x, y, width, height } = n.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      }));
      const three = await boxes();

      for (const box of three) {
        expect(Math.abs(box[3] - three[0][3])).toBeLessThanOrEqual(1);
        expect(box[2]).toBe(three[0][2]);
      }
      expect(await grid.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      if (mobile) {
        await host.setViewportSize({ width: 375, height: 667 });
        await expect.poll(() => grid.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        await host.setViewportSize({ width: 375, height: 812 });
      }
      await add('Rae');
      await expect(tiles).toHaveCount(4);
      const four = await boxes();
      expect(four[0][1]).toBe(four[1][1]);
      expect(four[0][0]).toBe(four[2][0]);
      const toggle = tiles.nth(2).locator('button');
      if (mobile) await toggle.tap();
      else await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      const focused = await boxes();
      expect(focused[2][1]).toBeLessThan(focused[0][1]);
      expect(focused[2][2]).toBeGreaterThan(focused[0][2]);
      expect(focused[2][3]).toBeGreaterThan(focused[0][3]);
      await toggle.click();
      await expect(grid.locator('.focused')).toHaveCount(0);
      await expect(grid.locator('audio')).toHaveCount(0);
      await host.context().grantPermissions(['camera', 'microphone']);
      await host.getByRole('button', { name: 'Turn camera on', exact: true }).click();
      const local = tiles.filter({ hasText: 'Sam' });
      await expect.poll(() => local.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth)).toBeGreaterThan(0);
      await local.locator('button').click();
      await expect(local.locator('video')).toHaveClass(/has-camera/);
      await expect(local.locator('img')).toHaveCount(0);
      await expect(local.locator('.tile-top')).toHaveText('Live');
      await expect(local.locator('.tile-live-dot')).toBeVisible();
      await expect(host.locator('.room-dock [aria-label="Leave call"] svg')).toHaveCSS('color', 'rgb(255, 41, 72)');
      const phone = host.getByRole('button', { name: 'Leave call', exact: true });
      await expect(phone).toHaveCSS('animation-name', 'reveal-phone');
      if (!mobile) {
        await phone.hover();
        await expect(phone).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(phone).toHaveCSS('border-radius', '50%');
      }
      await expect(guests[0].locator('.notice-call')).toHaveCSS('border-radius', '999px');
      await guests[0].locator('.notice-call .notice-close').click();
      await expect(guests[0].locator('.notice-call')).toHaveCount(0);
      await host.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
      await host.getByRole('button', { name: 'Turn camera off', exact: true }).click();
      await expect(local.locator('img')).toBeVisible();
      await expect(local.locator('.tile-top')).toHaveText('In the call');
    } finally {
      await Promise.all([host, ...guests].map(p => p.close()));
    }
  });
}
