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
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ok: true, user } }));
    const url = await enterRoom(page);
    const player = await page.locator('.player-shell').elementHandle();
    const world = page.getByRole('button', { name: 'INFLIX World' });
    await page.getByLabel('Open IZO').click();
    await expect(page.locator('.inflix-ai.is-open')).toBeVisible();
    await world.click();
    await expect(page.locator('.inflix-ai')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'INFLIX World' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'World sections' });
    await expect(nav.getByRole('button')).toHaveText([...destinations.slice(1), 'Discovery']);
    for (const name of [...destinations].reverse()) {
      await nav.getByRole('button', { name }).click();
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
      await expect(nav.locator('[aria-current]')).toBeInViewport({ ratio: 0.95 });
    }
    await expect(page.locator('.world-preview header')).toHaveCount(0);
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
    expect(
      await player!.evaluate(
        (el) => el === document.querySelector('.player-shell') && !el.hasAttribute('inert'),
      ),
    ).toBe(true);
    await expect(page).toHaveURL(url);
    await page.getByLabel('Open IZO').click();
    await expect(page.locator('.inflix-ai.is-open')).toBeVisible();
  });
}

test('World guest can cancel or sign in and return to the selected section', async ({ page }) => {
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { user: null } }));
  await page.route('**/api/auth/login', (route) => route.fulfill({ json: { ok: true, user } }));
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
  await expect(page.locator('.world-preview .ws')).toHaveAttribute('aria-label', 'Connections');
  await expect(page).toHaveURL(url);
  expect(await page.evaluate(() => sessionStorage.getItem('inflix-identity'))).toEqual(identity);
});

test('World and room controls fit narrow phones and landscape', async ({ page }) => {
  await enterRoom(page);
  await page.locator('.world-button').click();
  await expect(page.locator('.world-welcome')).toBeVisible();
  for (const [width, height] of [
    [280, 640],
    [320, 568],
    [390, 844],
    [844, 390],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.world-button')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.room-dock')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.world-welcome')).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => page.locator('.world-nav').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
});

test('World reverses its reveal and respects reduced motion', async ({ page }) => {
  await enterRoom(page);
  const globe = page.locator('.room-dock > .world-button');
  const panel = page.locator('.world-panel');
  await globe.click();
  await expect(panel).toHaveAttribute('data-expanded', '');
  await expect(panel.getByText('Never Watch Alone.')).toBeVisible();
  await panel.evaluate((el) => {
    const motion = el.getAnimations()[0];
    motion.pause();
    motion.currentTime = 160;
  });
  await expect(panel).toHaveCSS('clip-path', 'none');
  await expect(panel).toHaveCSS('opacity', '0.5');
  await page.screenshot({ path: test.info().outputPath('midpoint.png') });
  await panel.evaluate((el) => el.getAnimations()[0].play());
  await globe.click();
  await globe.click();
  await expect(panel).toHaveAttribute('data-expanded', '');
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await globe.click();
  await expect(panel).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await globe.click();
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await globe.click();
  await expect(panel).toHaveCount(0);
});

test('World layouts and mobile swipe keep all five destinations usable', async ({
  page,
  browserName,
}) => {
  const touch = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { ok: true, user } }));
  const now = Date.now();
  const person = {
    name: 'Sam',
    country: 'IN',
    seen: now - 240000,
    bio: 'Late shows and long conversations.',
    languages: 'English, Japanese',
    preferences: 'After 10 pm',
    genres: 'Drama, Sci-Fi',
    favourites: 'Interstellar, Arrival',
  };
  const title = 'Demon Slayer';
  await page.route('**/api/world', (route) => {
    const { section } = route.request().postDataJSON();
    const mine = section === 'My Posts';
    return route.fulfill({
      json: {
        now,
        people: { sam: person, [user.id]: { ...person, name: 'Alex' } },
        posts:
          mine || section === 'Discovery'
            ? [
                {
                  id: 'p',
                  title,
                  owner: mine ? user.id : 'sam',
                  invitation: 'Anyone up for the first episode tonight?',
                  genre: 'Action',
                  language: 'Japanese with English subtitles',
                  preferred: '10 pm',
                  expires_at: now + 80000000,
                  pending: 0,
                  connected: 1,
                },
              ]
            : undefined,
        requests:
          section === 'Requests'
            ? [{ id: 'r', title, owner: user.id, sender: 'sam', status: 'Accepted' }]
            : undefined,
        connections:
          section === 'Connections'
            ? [
                {
                  id: 'r',
                  title,
                  partner: 'sam',
                  preview: 'Ready for the first episode?',
                  activity: now,
                  unread: 1,
                },
              ]
            : undefined,
      },
    });
  });
  await enterRoom(page);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('.world-button').click();
    const panel = page.locator('.world-panel');
    await expect(panel.locator('.world-welcome')).toBeVisible();
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    for (const name of ['Welcome', ...destinations]) {
      if (name !== 'Welcome') {
        if (width < 500 && name !== 'Discovery') {
          if (touch) {
            await touch.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [{ x: 230, y: 335 }],
            });
            for (const x of [200, 160, 120, 60])
              await touch.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [{ x, y: 340 }],
              });
            await expect(panel.locator('.world-pages > .world-preview[inert]')).toHaveCount(1);
            await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          } else {
            await panel.dispatchEvent('touchstart', {
              touches: [{ identifier: 0, clientX: 230, clientY: 300 }],
            });
            await panel.dispatchEvent('touchend', {
              changedTouches: [{ identifier: 0, clientX: 60, clientY: 320 }],
            });
          }
        } else await panel.getByRole('button', { name, exact: true }).click();
        await expect(panel.locator('.world-preview:not([inert]) .ws')).toHaveAttribute(
          'aria-label',
          name,
        );
        await expect(panel.locator('.ws article,.ws-profile')).toBeVisible();
        expect(
          await panel.locator('.ws').evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        if (name === 'My Posts')
          expect((await panel.locator('.ws-create').boundingBox())!.width).toBeGreaterThan(90);
      }
      if (name === 'My Posts') {
        await panel.locator('.ws-create').click();
        await page.screenshot({
          path: test.info().outputPath(width + '-Create.png'),
          animations: 'disabled',
        });
        await panel.getByText('Cancel', { exact: true }).click();
      }
      if (width !== 320)
        await page.screenshot({
          path: test.info().outputPath(width + '-' + name.replaceAll(' ', '') + '.png'),
          animations: 'disabled',
        });
    }
    await panel.getByText('Edit profile').click();
    await panel.getByLabel('World display name').focus();
    await page.screenshot({ path: test.info().outputPath(width + '-Editor.png') });
    await panel.getByRole('switch').click();
    expect(await panel.locator('.ws').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.locator('.world-button').click();
    await expect(panel).toHaveCount(0);
  }
});

test('IZO animates each mobile opening and closing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enterRoom(page);
  await page.evaluate(() => {
    document.addEventListener('transitionrun', (event) => {
      const el = event.target as HTMLElement;
      if (el.matches('.inflix-ai-mobile') && event.propertyName === 'clip-path')
        el.dataset.motion = el.classList.contains('is-open') ? 'opening' : 'closing';
    });
  });
  const panel = page.locator('.inflix-ai-mobile');
  for (let i = 0; i < 3; i++) {
    await page.getByLabel('Open IZO').click();
    await expect(panel).toHaveAttribute('data-motion', 'opening');
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.getByLabel('Close IZO').click();
    await expect(panel).toHaveAttribute('data-motion', 'closing');
    await expect(panel).toHaveCount(0);
  }
});

test('phone Back dismisses the active surface before asking to leave', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const url = await enterRoom(page);
  const leave = page.locator('.leave-room-modal');
  for (const [button, surface] of [
    [page.locator('.room-dock [title="Chat"]'), page.getByLabel('Message your room')],
    [page.locator('.world-button'), page.locator('.world-panel')],
    [page.getByLabel('Open IZO'), page.locator('.inflix-ai.is-open')],
    [page.getByRole('button', { name: 'Dive IN' }), page.getByLabel('Media link')],
  ] as const) {
    await button.click();
    await expect(surface).toBeVisible();
    await page.goBack();
    await expect(surface).toBeHidden();
    await expect(leave).toBeHidden();
    await expect(page).toHaveURL(url);
  }
  await page.goBack();
  await expect(leave).toBeVisible();
  await page.goBack();
  await expect(leave).toBeHidden();
  await expect(page).toHaveURL(url);
});

test('returning to a silent connection restores the room without waiting for heartbeat expiry', async ({ page }) => {
  let connections = 0;
  let drop = false;
  let upgraded = false;
  await page.routeWebSocket(/\/(socket\.io|api\/socket)\//, client => {
    const server = client.connectToServer();
    const index = ++connections;
    client.onMessage(message => {
      if (message === '5' || String(message).startsWith('42')) upgraded = true;
      server.send(message);
    });
    server.onMessage(message => {
      if (!drop || index > 1) client.send(message);
    });
  });
  const url = await enterRoom(page);
  await expect.poll(() => upgraded).toBe(true);
  drop = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => connections, { timeout: 4500 }).toBe(2);
  await expect(page.getByText('1 online', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('button', { name: 'Room settings' })).toBeVisible();
});
