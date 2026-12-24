import { currentTitle } from './currentTitle';
import { test, expect, firefox, type Page, type Route } from '@playwright/test';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const fixture = path.resolve('tests/fixtures/flower.mp4');
const mediaBytes = readFileSync(fixture);
async function serveMedia(route: Route) {
  const range = route.request().headers().range;
  const [, from, to] = /bytes=(\d+)-(\d*)/.exec(range || '') || [];
  const start = from ? Number(from) : 0,
    end = to ? Math.min(Number(to), mediaBytes.length - 1) : mediaBytes.length - 1;
  await route.fulfill({
    status: range ? 206 : 200,
    body: mediaBytes.subarray(start, end + 1),
    contentType: 'video/mp4',
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${mediaBytes.length}` } : {}),
    },
  });
}

async function createRoom(page: Page, name = 'Advitiya') {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Create my room' }).click();
  await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
  await expect(page.getByRole('heading', { name: 'So, what are we watching tonight?' })).toBeVisible();
  return page.url();
}
async function joinRoom(page: Page, url: string, name = 'Rahul') {
  await page.goto(url);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Let me in' }).click();
  await expect(page.getByText('2 online')).toBeVisible();
}
async function addFixture(page: Page) {
  await page.getByRole('button', { name: 'Dive IN' }).click();
  await page.getByLabel('Media link').fill('https://media.example.test/flower.mp4');
  await page.getByLabel('Give it a title').fill('A moment in the garden');
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  await currentTitle(page, 'A moment in the garden');
  await expect
    .poll(() =>
      page.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.readyState),
    )
    .toBeGreaterThanOrEqual(2);
}
test('home page, media tabs, FAQ, and desktop layout', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  // The two-line hero rotates, so check the accessible headline in any phase.
  const hero = page.getByRole('main').getByRole('heading', { level: 1 });
  await expect(hero).toBeVisible();
  await expect(hero).toHaveAccessibleName(/\S.+\. .+\.$/);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'test-results/desktop-home.png', fullPage: true });
  await page.getByRole('tab', { name: 'Music sessions' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your favorite songs. Your favorite people.' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'What can we watch or listen to?' }).click();
  await expect(
    page.getByText('Add a direct link to a video or audio file, or an HLS live stream.', {
      exact: false,
    }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
test('desktop navigation opens room creation after scrolling past the hero', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tablist', { name: 'Ways to spend time together' }).scrollIntoViewIfNeeded();
  const create = page.getByRole('banner').getByRole('button', { name: 'Create a room', exact: true });
  await expect(create).toHaveCSS('opacity', '1');
  await create.click();
  await expect(page.getByLabel('Your name')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create my room' })).toBeEnabled();
});

test('two independent browsers share chat, media playback, permissions, and restored sessions', async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://media.example.test/flower.mp4', serveMedia);
  const url = await createRoom(page);
  await page.screenshot({ path: 'test-results/desktop-room-empty.png', fullPage: true });
  const guestContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const guest = await guestContext.newPage();
  guest.on('pageerror', (e) => errors.push(e.message));
  await guest.route('https://media.example.test/flower.mp4', serveMedia);
  await joinRoom(guest, url);
  for (const participant of [page, guest]) {
    await participant.getByRole('navigation', { name: 'Room controls' })
      .getByRole('button', { name: 'Chat', exact: true }).click();
  }
  await page.getByRole('textbox', { name: 'Message your room' }).fill('Ready for movie night? 🍿');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(guest.getByText('Ready for movie night? 🍿', { exact: true })).toBeVisible();
  await guest.getByRole('textbox', { name: 'Message your room' }).fill('Ready! Press play.');
  await guest.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText('Ready! Press play.', { exact: true })).toBeVisible();
  await addFixture(page);
  await currentTitle(guest, 'A moment in the garden');
  await expect(
    guest.getByRole('button', { name: 'Play for everyone', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await expect
    .poll(() => guest.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.paused))
    .toBe(false);
  await page.getByRole('button', { name: 'Pause for everyone', exact: true }).click();
  await expect
    .poll(() => guest.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.paused))
    .toBe(true);
  await page.getByRole('slider', { name: 'Seek for everyone' }).fill('3');
  await expect
    .poll(() =>
      guest
        .locator('.player-screen video')
        .evaluate((el: HTMLVideoElement) => Math.abs(el.currentTime - 3)),
    )
    .toBeLessThan(0.3);
  await page.getByRole('combobox', { name: 'Playback speed for everyone' }).selectOption('1.5');
  await expect(guest.getByRole('combobox', { name: 'Playback speed for everyone' })).toHaveValue(
    '1.5',
  );
  await page.getByRole('button', { name: 'Room settings' }).click();
  await page.getByRole('switch', { name: 'Everyone can control playback' }).click();
  await page.getByRole('switch', { name: 'Lock room' }).click();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(
    guest.getByRole('button', { name: 'Play for everyone', exact: true }).last(),
  ).toBeEnabled();
  await guest.reload();
  await currentTitle(guest, 'A moment in the garden');
  await guest.locator('.room-dock').getByText('Chat').click();
  await expect(guest.getByText('Ready for movie night? 🍿', { exact: true })).toBeVisible();
  await page.locator('.room-dock').getByText('Chat').click();
  await page.screenshot({ path: 'test-results/desktop-room-active.png', fullPage: true });
  await page.getByRole('button', { name: 'Invite friends', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Room locked' })).toBeVisible();
  await expect(page.getByLabel('Or share the link')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Room settings' }).click();
  await page.getByRole('switch', { name: 'Lock room' }).click();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Invite friends', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Better with your people.' })).toBeVisible();
  await expect(page.getByLabel('Or share the link')).toHaveValue(url);
  await page.getByRole('button', { name: 'Close dialog' }).click();
  expect(errors).toEqual([]);
  await guestContext.close();
});
test('local playback stays responsive during delayed network mutations', async ({
  page,
  browser,
}) => {
  let delayedCommands = 0;
  let forwardedCommands = 0;

  await page.routeWebSocket(/socket\.io/, (route) => {
    const server = route.connectToServer();

    route.onMessage((message) => {
      if (
        typeof message === 'string' &&
        message.includes('"playback:update"')
      ) {
        delayedCommands++;

        setTimeout(() => {
          forwardedCommands++;
          server.send(message);
        }, 1200);

        return;
      }

      server.send(message);
    });
  });

  await page.route(
    'https://media.example.test/flower.mp4',
    serveMedia,
  );

  const url = await createRoom(page);
  const context = await browser.newContext();

  try {
    const guest = await context.newPage();

    await guest.route(
      'https://media.example.test/flower.mp4',
      serveMedia,
    );

    await joinRoom(guest, url);
    await addFixture(page);
    await currentTitle(guest, 'A moment in the garden');

    const hostVideo = page.locator('.player-screen video');
    const guestVideo = guest.locator('.player-screen video');

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.readyState),
    ).toBeGreaterThanOrEqual(2);

    await page.getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).last().click();

    await expect.poll(() =>
      hostVideo.evaluate((v: HTMLVideoElement) => v.paused),
      { timeout: 800, intervals: [25, 50, 100] },
    ).toBe(false);

    expect(forwardedCommands).toBe(0);

    await page.getByRole('button', {
      name: 'Pause for everyone',
      exact: true,
    }).click();

    await expect.poll(() =>
      hostVideo.evaluate((v: HTMLVideoElement) => v.paused),
      { timeout: 800, intervals: [25, 50, 100] },
    ).toBe(true);

    await expect.poll(() => delayedCommands).toBe(2);
    await expect.poll(() => forwardedCommands).toBe(2);

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.paused),
    ).toBe(true);

    // Wait for another authoritative synchronization cycle.
    await page.waitForTimeout(4500);

    expect(await hostVideo.evaluate(
      (v: HTMLVideoElement) => v.paused,
    )).toBe(true);

    expect(await guestVideo.evaluate(
      (v: HTMLVideoElement) => v.paused,
    )).toBe(true);
  } finally {
    await context.close();
  }
});

test('playback recovers after a lost mutation acknowledgment', async ({
  page,
  browser,
}) => {
  let mutationCount = 0;
  let droppedAcks = 0;
  let syncRequests = 0;
  let droppedAckId: string | undefined;

  await page.routeWebSocket(/socket\.io/, (route) => {
    const server = route.connectToServer();

    route.onMessage((message) => {
      if (typeof message === 'string') {
        const mutation = /^42(\d+)\["playback:update"/.exec(message);

        if (mutation) {
          mutationCount++;

          if (mutationCount === 1) {
            droppedAckId = mutation[1];
          }
        }

        if (/^42\d+\["playback:sync"/.test(message)) {
          syncRequests++;
        }
      }

      server.send(message);
    });

    server.onMessage((message) => {
      if (typeof message === 'string') {
        const ack = /^43(\d+)\[/.exec(message);

        if (ack && ack[1] === droppedAckId) {
          droppedAcks++;
          return;
        }
      }

      route.send(message);
    });
  });

  await page.route(
    'https://media.example.test/flower.mp4',
    serveMedia,
  );

  const url = await createRoom(page);
  const context = await browser.newContext();

  try {
    const guest = await context.newPage();

    await guest.route(
      'https://media.example.test/flower.mp4',
      serveMedia,
    );

    await joinRoom(guest, url);
    await addFixture(page);
    await currentTitle(guest, 'A moment in the garden');

    const hostVideo = page.locator('.player-screen video');
    const guestVideo = guest.locator('.player-screen video');

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.readyState),
    ).toBeGreaterThanOrEqual(2);

    await page.getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).last().click();

    await expect.poll(() => droppedAcks).toBe(1);

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.paused),
    ).toBe(false);

    // Queue a pause while the first acknowledgment is missing.
    await page.getByRole('button', {
      name: 'Pause for everyone',
      exact: true,
    }).click();

    await expect.poll(() =>
      hostVideo.evaluate((v: HTMLVideoElement) => v.paused),
      { timeout: 800, intervals: [25, 50, 100] },
    ).toBe(true);

    expect(mutationCount).toBe(1);

    const previousSyncRequests = syncRequests;

    // The first request must time out and recover before
    // the queued pause is sent.
    await expect.poll(() => mutationCount, {
      timeout: 15000,
    }).toBe(2);

    expect(syncRequests).toBeGreaterThan(previousSyncRequests);

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.paused),
    ).toBe(true);

    // Wake the auto-hidden controls through normal pointer movement.
    await page.locator('.player-screen').hover({
      position: { x: 20, y: 20 },
    });

    await expect(page.locator('.player-shell'))
      .not.toHaveClass(/controls-hidden/);

    // Verify that the queue remains usable after recovery.
    await page.locator('.player-controls').getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).click();

    await expect.poll(() => mutationCount).toBe(3);

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.paused),
    ).toBe(false);

    await page.getByRole('button', {
      name: 'Pause for everyone',
      exact: true,
    }).click();

    await expect.poll(() => mutationCount).toBe(4);

    await expect.poll(() =>
      guestVideo.evaluate((v: HTMLVideoElement) => v.paused),
    ).toBe(true);

    expect(await hostVideo.evaluate(
      (v: HTMLVideoElement) => v.paused,
    )).toBe(true);

    expect(droppedAcks).toBe(1);
    expect(mutationCount).toBe(4);
  } finally {
    await context.close();
  }
});

test('voice and video connect with simulated devices, and the call can be left independently', async ({
  page,
  browser,
}) => {
  const url = await createRoom(page);
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const guest = await context.newPage();
  await joinRoom(guest, url);
  await page.getByRole('button', { name: 'Join with your microphone', exact: true }).click();
  await guest.getByRole('button', { name: 'Join with your microphone', exact: true }).click();
  await expect(page.locator('.call-audio-anchors .tile-top').filter({ hasText: /In the call|Speaking/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Turn camera on' }).click();
  await guest.getByRole('button', { name: 'Turn camera on' }).click();
  await expect
    .poll(
      () =>
        guest
          .locator('.person-tile')
          .filter({ hasText: 'Advitiya' })
          .locator('video')
          .evaluate((el: HTMLVideoElement) => el.readyState),
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(2);
  await expect
    .poll(
      () =>
        page
          .locator('.person-tile')
          .filter({ hasText: 'Rahul' })
          .locator('video')
          .evaluate((el: HTMLVideoElement) => el.readyState),
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(2);
  await page.getByRole('button', { name: 'Mute microphone' }).click();
  await expect(page.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
  await page.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave call', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Join with your microphone', exact: true })).toBeVisible();
  await expect(page.getByText('2 online')).toBeVisible();
  await context.close();
});
test('mobile has no horizontal overflow and switches between watch, chat, people, and calls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'test-results/mobile-home.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await createRoom(page, 'Maya');
  await page.screenshot({ path: 'test-results/mobile-room.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page
    .getByRole('navigation', { name: 'Room controls' })
    .getByRole('button', { name: 'Chat', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: 'Message your room' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message your room' }).fill('Hello from my phone!');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText('Hello from my phone!', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/mobile-chat.png', fullPage: true });
  await page
    .getByRole('navigation', { name: 'Room controls' })
    .getByRole('button', { name: 'People', exact: true })
    .click();
  await expect(page.locator('.participants-panel h3')).toHaveText(await page.locator('.room-heading > span').innerText());
  await page
    .getByRole('navigation', { name: 'Room controls' })
    .getByRole('button', { name: 'Video', exact: true })
    .click();
  await expect(page.getByText('Join the call to see and hear each other while you watch.')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Room controls' })
    .getByRole('button', { name: 'Video', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'So, what are we watching tonight?' })).toBeVisible();
});
test('invalid room codes display helpful errors, and dialogs work with the keyboard', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Join a room', exact: true }).first().click();
  await page.getByLabel('Your name').fill('Maya');
  await page.getByLabel('Room code').fill('ZZZZZZ');
  await page.getByRole('button', { name: 'Let me in' }).click();
  await expect(page.getByRole('alert')).toContainText('could not be found');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a single video loops repeatedly for both viewers', async ({ page, browser }) => {
  const guest = await browser.newPage();
  try {
    for (const viewer of [page, guest])
      await viewer.route('https://media.example.test/flower.mp4', serveMedia);
    const url = await createRoom(page);
    await addFixture(page);
    await joinRoom(guest, url);
    await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
    for (let loop = 0; loop < 2; loop++) {
      for (const nearEnd of [true, false]) {
        await Promise.all([page, guest].map(viewer =>
          expect.poll(() => viewer.locator('.player-screen video').evaluate(
            (video: HTMLVideoElement, end) => !video.paused &&
              (end ? video.currentTime > 3 : video.currentTime > 0 && video.currentTime < 2),
            nearEnd,
          )).toBe(true),
        ));
      }
    }
  } finally {
    await guest.close();
  }
});

test('the shared queue advances once at the end, plays a file from the device, and can be cleared', async ({
  page,
}) => {
  await page.route('https://media.example.test/flower.mp4', serveMedia);
  await createRoom(page);
  await addFixture(page);
  await page.getByRole('button', { name: 'Add media', exact: true }).click();
  await page.getByRole('tab', { name: 'Play without uploading' }).click();
  await page.getByLabel('Video or song').setInputFiles(fixture);
  await expect(page.getByLabel('Give it a title')).toHaveValue('flower');
  await page.getByLabel('Give it a title').fill('Big Buck Bunny');
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  await expect(page.locator('.queue-item')).toHaveCount(2);
  await expect(page.locator('.queue-item strong')).toHaveText(['Big Buck Bunny', 'A moment in the garden']);
  const preview = page.locator('.queue-item').filter({ hasText: 'Big Buck Bunny' }).locator('canvas');
  await expect.poll(() => preview.evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('2d')!.getImageData(84, 47, 1, 1).data[3],
  )).toBe(255);
  await page.getByRole('slider', { name: 'Seek for everyone' }).fill('4.8');
  await expect(page.locator('.player-time')).toContainText('0:04');
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await currentTitle(page, 'Big Buck Bunny');
  // The file added from this device plays here without being asked for again.
  await expect
    .poll(() =>
      page
        .locator('.player-screen video')
        .evaluate((el: HTMLVideoElement) => el.src.startsWith('blob:') && el.currentTime > 0),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Pause for everyone', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Big Buck Bunny' }).click();
  await currentTitle(page, 'A moment in the garden');
  await page.getByRole('button', { name: 'Remove A moment in the garden' }).click();
  await expect(page.getByRole('heading', { name: 'So, what are we watching tonight?' })).toBeVisible();
  await page.locator('.room-dock').getByText('Chat').click();
  await page.getByLabel('Send a reaction').click();
  await page.getByRole('button', { name: 'React 🍿', exact: true }).click();
  await expect(page.locator('.floating-reactions')).toContainText('Advitiya');
});

// Optional mixed-engine coverage: inflix_STREAM_BROWSER=firefox (requires Firefox installed).
const firefoxViewer = process.env.inflix_STREAM_BROWSER === 'firefox';
for (const mobile of firefoxViewer ? [false] : [false, true]) {
  test(`a file played without uploading streams in sync on ${firefoxViewer ? 'Firefox' : mobile ? 'mobile' : 'desktop'}`, async ({
    page,
    browser,
  }) => {
    const requests: string[] = [];
    page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`));
    const url = await createRoom(page);
    const viewerBrowser = firefoxViewer
      ? await firefox.launch({ firefoxUserPrefs: { 'media.autoplay.default': 0 } })
      : browser;
    const context = await viewerBrowser.newContext(
      mobile
        ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
        : { permissions: [] },
    );
    try {
      const guest = await context.newPage();
      await joinRoom(guest, url);

      await page.getByRole('button', { name: 'Dive IN' }).click();
      await page.getByRole('tab', { name: 'Play without uploading' }).click();
      await page.getByLabel('Video or song').setInputFiles(fixture);
      await page.getByRole('button', { name: 'Add to our queue' }).click();
      await currentTitle(page, 'flower');

      // The guest isn't asked for the file: it arrives from the sharer's device.
      const video = (p: Page) => p.locator('.player-screen video');
      await expect
        .poll(
          () =>
            video(guest).evaluate(
              (el: HTMLVideoElement) => el.src.includes('/p2p/') && el.readyState >= 3,
            ),
          { timeout: 30_000 },
        )
        .toBe(true);
      await expect(guest.getByText('on this device')).toHaveCount(0);
      expect(await video(guest).evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(4);
      // Nothing was uploaded anywhere.
      expect(requests.filter((r) => !r.startsWith('GET ') && !r.includes('/socket.io/'))).toEqual(
        [],
      );

      await page.getByRole('slider', { name: 'Seek for everyone' }).fill('2');
      await expect
        .poll(() =>
          video(guest).evaluate((el: HTMLVideoElement) => Math.abs(el.currentTime - 2) < 0.3),
        )
        .toBe(true);
      await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
      for (const p of [page, guest])
        await expect
          .poll(() => video(p).evaluate((el: HTMLVideoElement) => !el.paused && el.currentTime > 2))
          .toBe(true);
      const [mine, theirs] = await Promise.all(
        [page, guest].map((p) => video(p).evaluate((el: HTMLVideoElement) => el.currentTime)),
      );
      expect(Math.abs(mine - theirs)).toBeLessThan(0.5);
      if (!firefoxViewer) {
        for (const client of [page, guest]) {
          await expect.poll(() => video(client).evaluate((el: HTMLVideoElement) =>
            !el.paused && el.currentTime > 0 && el.currentTime < 2)).toBe(true);
        }
      }
    } finally {
      await context.close();
      if (firefoxViewer) await viewerBrowser.close();
    }
  });
}

test('when the sharer is away, someone with the same file can play their own copy', async ({
  page,
  browser,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`));
  const url = await createRoom(page);
  const context = await browser.newContext();
  const guest = await context.newPage();

  await page.getByRole('button', { name: 'Dive IN' }).click();
  await page.getByRole('tab', { name: 'Play without uploading' }).click();
  await page.getByLabel('Video or song').setInputFiles(fixture);
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  await currentTitle(page, 'flower');
  // The sharer reloads: the file is no longer open there, so it's asked for again...
  await page.reload();
  await expect(page.getByText('Choose the file again to carry on.')).toBeVisible();
  // Join after reload so the tiny fixture cannot already be in the guest's
  // read-ahead buffer. The guest must request bytes from the unavailable sharer.
  await joinRoom(guest, url);
  await expect(guest.getByText('Waiting for Advitiya’s device…')).toBeVisible({ timeout: 30_000 });
  await guest.getByLabel('Choose the file').setInputFiles(fixture);
  await expect(guest.getByText('Waiting for Advitiya’s device…')).toHaveCount(0);
  await expect
    .poll(() =>
      guest
        .locator('.player-screen video')
        .evaluate((el: HTMLVideoElement) => el.src.startsWith('blob:') && el.readyState >= 2),
    )
    .toBe(true);
  await context.close();
});

// A larger valid MP4 with a trailing free-space box exercises multiple read-ahead windows.
test('peer file ranges remain byte-exact with latency, reconnection, cancellation, and backward seeks', async ({
  page,
  browser,
}) => {
  const payload = Buffer.alloc(8 * 1024 * 1024 + 8);
  payload.writeUInt32BE(payload.length, 0);
  payload.write('free', 4);
  for (let i = 8; i < payload.length; i++) payload[i] = (i * 31 + (i >>> 8)) & 255;
  const file = Buffer.concat([mediaBytes, payload]);
  const url = await createRoom(page);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    // Add 120 ms to each request, without changing the real WebRTC response path.
    await context.addInitScript(() => {
      const createChannel = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...args) {
        if (args[0] === 'file')
          (window as unknown as { fileTestPeer: RTCPeerConnection }).fileTestPeer = this;
        return createChannel.apply(this, args);
      };
      const send = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (data: string) {
        if (typeof data === 'string' && JSON.parse(data).start !== undefined) {
          setTimeout(() => {
            if (this.readyState === 'open') send.call(this, data);
          }, 120);
        } else send.call(this, data);
      };
    });
    const guest = await context.newPage();
    await joinRoom(guest, url);
    await page.getByRole('button', { name: 'Dive IN' }).click();
    await page.getByRole('tab', { name: 'Play without uploading' }).click();
    await page
      .getByLabel('Video or song')
      .setInputFiles({ name: 'large.mp4', mimeType: 'video/mp4', buffer: file });
    await page.getByRole('button', { name: 'Add to our queue' }).click();
    const video = guest.locator('.player-screen video');
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
      .toBeGreaterThanOrEqual(3);
    const src = await video.getAttribute('src');
    expect(src).toContain('/p2p/');
    const ranges = [
      `bytes=0-${file.length - 1}`,
      'bytes=524281-1572877',
      'bytes=-4097',
      'bytes=0-1',
      `bytes=${file.length}-`,
    ];
    for (const range of ranges) {
      const result = await guest.evaluate(
        async ({ src, range }) => {
          const response = await fetch(src!, { headers: { Range: range } });
          let data: ArrayBuffer;
          if (range.startsWith('bytes=0-') && range !== 'bytes=0-1') {
            const reader = response.body!.getReader();
            const first = await reader.read();
            // Force the real data channel to disappear after a partial block has arrived.
            (window as unknown as { fileTestPeer: RTCPeerConnection }).fileTestPeer.close();
            const pieces = [first.value!];
            for (let part; !(part = await reader.read()).done;) pieces.push(part.value!);
            const joined = new Uint8Array(
              pieces.reduce((size, piece) => size + piece.byteLength, 0),
            );
            let at = 0;
            for (const piece of pieces) {
              joined.set(piece, at);
              at += piece.byteLength;
            }
            data = joined.buffer;
          } else data = await response.arrayBuffer();
          const hash = await crypto.subtle.digest('SHA-256', data);
          return {
            status: response.status,
            size: data.byteLength,
            range: response.headers.get('content-range'),
            hash: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''),
          };
        },
        { src, range },
      );
      const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(range)!;
      const start = from ? Number(from) : file.length - Number(to);
      const end = from ? (to ? Number(to) + 1 : file.length) : file.length;
      expect(result.status).toBe(start >= file.length ? 416 : 206);
      expect(result.size).toBe(Math.max(0, end - start));
      expect(result.hash).toBe(
        createHash('sha256').update(file.subarray(start, end)).digest('hex'),
      );
      expect(result.range).toBe(
        start >= file.length
          ? `bytes */${file.length}`
          : `bytes ${start}-${end - 1}/${file.length}`,
      );
    }
    await guest.evaluate(async (src) => {
      const abort = new AbortController();
      const response = await fetch(src!, { signal: abort.signal });
      await response.body!.getReader().read();
      abort.abort();
    }, src);
    // A cancelled download must not prevent a subsequent player seek.
    await page.getByRole('slider', { name: 'Seek for everyone' }).fill('3');
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeCloseTo(3, 0);
  } finally {
    await context.close();
  }
});

test('stream clock corrections wait for buffered data but host seeks still apply', async ({
  page,
  browser,
}) => {
  const url = await createRoom(page);
  const context = await browser.newContext();
  try {
    const guest = await context.newPage();
    await joinRoom(guest, url);
    await page.getByRole('button', { name: 'Dive IN' }).click();
    await page.getByRole('tab', { name: 'Play without uploading' }).click();
    await page.getByLabel('Video or song').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Add to our queue' }).click();
    const video = guest.locator('.player-screen video');
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
      .toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(0.1);
    // Model a decoder stalled at the start with no buffered destination to seek into.
    await video.evaluate((el: HTMLVideoElement) => {
      el.dataset.seeks = '[]';
      Object.defineProperties(el, {
        readyState: { configurable: true, get: () => 2 },
        buffered: { configurable: true, get: () => ({ length: 0 }) },
        currentTime: {
          configurable: true,
          get: () => 0,
          set: (value) => {
            el.dataset.seeks = JSON.stringify([...JSON.parse(el.dataset.seeks!), value]);
          },
        },
      });
    });
    await page.waitForTimeout(3200);
    expect(await video.getAttribute('data-seeks')).toBe('[]');
    await page.getByRole('slider', { name: 'Seek for everyone' }).fill('2');
    await expect
      .poll(() => video.evaluate((el) => JSON.parse((el as HTMLElement).dataset.seeks!).length))
      .toBe(1);
  } finally {
    await context.close();
  }
});

test('room code notification clears the playback timeline', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-write']);
  await page.route('https://media.example.test/flower.mp4', serveMedia);
  await createRoom(page);
  await addFixture(page);
  await page.locator('.room-code').click();
  const toast = page.locator('.toast');
  await expect(toast).toHaveText('Room code copied.');
  await expect(toast.locator('.lucide-check')).toBeVisible();
  const seek = page.getByRole('slider', { name: 'Seek for everyone' });
  expect(await toast.evaluate(el => el.getBoundingClientRect().bottom))
    .toBeLessThan(await seek.evaluate(el => el.getBoundingClientRect().top));
});

for (const width of [390, 1440]) {
  test(`chat opens at the latest message without scrolling through history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await createRoom(page, 'Maya');
    const controls = page.getByRole('navigation', { name: 'Room controls' });
    const chat = controls.getByRole('button', { name: 'Chat', exact: true });
    await chat.click();
    // Simulate a long history without triggering message rate limits.
    await page.addStyleTag({ content: '.chat-messages::before { content: ""; flex: 0 0 1800px; }' });
    const input = page.getByRole('textbox', { name: 'Message your room' });
    await input.fill('Last message');
    await input.press('Enter');
    await expect(page.locator('.chat-messages')).toContainText('Last message');
    await controls.getByRole('button', { name: 'People', exact: true }).click();
    await chat.click();
    const list = page.locator('.chat-messages');
    expect(await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    await expect(list.getByText('Last message')).toBeInViewport();
  });
}

test('cancelling screen capture shows an informational notice', async ({ page }) => {
  await createRoom(page);
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      throw new DOMException('Cancelled', 'NotAllowedError');
    };
  });
  await page.getByRole('button', { name: 'Share screen', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('cancelled');
  await expect(page.locator('.toast .toast-info')).toBeVisible();
  await expect(page.locator('.toast .lucide-check')).toHaveCount(0);
});



test('leaving during restoration does not reopen the room', async ({ page, browser }) => {
  let disconnect: (() => Promise<void>) | undefined;
  let holdRestore = false;
  let heldAck: (() => void) | undefined;
  let replayState: (() => void) | undefined;

  await page.routeWebSocket(/socket\.io/, route => {
    const server = route.connectToServer();
    let joinAck: string | undefined;

    disconnect = () => route.close();

    route.onMessage(message => {
      if (holdRestore && typeof message === 'string') {
        const join = /^42(\d+)\["room:join"/.exec(message);
        if (join) joinAck = join[1];
      }

      server.send(message);
    });

    server.onMessage(message => {
      if (holdRestore && typeof message === 'string') {
        if (message.startsWith('42["room:state",')) {
          replayState = () => route.send(message);
        }

        const ack = /^43(\d+)\[/.exec(message);

        if (ack && joinAck && ack[1] === joinAck) {
          heldAck = () => route.send(message);
          return;
        }
      }

      route.send(message);
    });
  });

  const url = await createRoom(page);
  const guest = await browser.newPage();

  try {
    await joinRoom(guest, url);

    holdRestore = true;
    await disconnect?.();

    await expect.poll(() => Boolean(heldAck)).toBe(true);
    await expect.poll(() => Boolean(replayState)).toBe(true);
    await expect(page.locator('.connection-banner')).toBeVisible();

    await page.locator('.room-account-button').click();

    await page.locator('.room-guest-options')
      .getByText('Leave room', { exact: true }).click();

    await page.getByRole('dialog')
      .getByRole('button', { name: 'Leave room', exact: true })
      .click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.inflix-ai')).toHaveCount(0);

    holdRestore = false;
    heldAck?.();
    replayState?.();

    await page.waitForTimeout(1500);

    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.inflix-ai')).toHaveCount(0);
    await expect(page.locator('.connection-banner')).toHaveCount(0);

    await expect(page.getByRole('main').getByRole('button', {
      name: 'Create a room',
      exact: true,
    })).toBeVisible();
  } finally {
    await guest.close();
  }
});

test('room stays mounted during delayed membership restoration', async ({ page, browser }) => {
  let disconnect: (() => Promise<void>) | undefined;
  let delayRestore = false;
  let restorationHeld = false;
  let releaseRestore: (() => void) | undefined;
  let syncBeforeRestore = 0;

  await page.routeWebSocket(/socket\.io/, route => {
    const server = route.connectToServer();
    let joinAck: string | undefined;

    disconnect = () => route.close();

    route.onMessage(message => {
      if (typeof message === 'string' && delayRestore) {
        const join = /^42(\d+)\["room:join"/.exec(message);
        if (join) joinAck = join[1];

        if (/^42\d+\["playback:sync"/.test(message))
          syncBeforeRestore++;
      }

      server.send(message);
    });

    server.onMessage(message => {
      if (typeof message === 'string' && delayRestore) {
        const ack = /^43(\d+)\[/.exec(message);

        if (ack && joinAck && ack[1] === joinAck) {
          restorationHeld = true;

          releaseRestore = () => {
            delayRestore = false;
            serverMessageRelease();
          };

          const serverMessageRelease = () => route.send(message);
          return;
        }
      }

      route.send(message);
    });
  });

  const url = await createRoom(page);
  const guest = await browser.newPage();

  try {
    await joinRoom(guest, url);

    await page.route('https://media.example.test/**', serveMedia);
    await guest.route('https://media.example.test/**', serveMedia);
    await addFixture(page);
    await currentTitle(guest, 'A moment in the garden');

    const video = page.locator('.player-screen video');

    await video.evaluate(el => {
      el.setAttribute('data-recovery-test', 'original');
    });

    delayRestore = true;
    await disconnect?.();

    await expect.poll(() => restorationHeld).toBe(true);

    await expect(page.locator('.connection-banner')).toBeVisible();
    await expect(page).toHaveURL(url);
    await expect(video).toHaveAttribute('data-recovery-test', 'original');

    await page.waitForTimeout(3000);

    await expect(page.locator('.connection-banner')).toBeVisible();
    await expect(video).toHaveAttribute('data-recovery-test', 'original');
    expect(syncBeforeRestore).toBe(0);

    releaseRestore?.();

    await expect(page.locator('.connection-banner')).toHaveCount(0);
    await expect(page).toHaveURL(url);
    await expect(video).toHaveAttribute('data-recovery-test', 'original');

    await expect(page.getByRole('button', {
      name: 'Room settings',
    })).toBeVisible();

    await page.locator('.player-screen').hover({
      position: { x: 20, y: 20 },
    });

    await page.locator('.player-controls').getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).click();

    await expect.poll(() =>
      guest.locator('.player-screen video').evaluate(
        (el: HTMLVideoElement) => el.paused,
      ),
    ).toBe(false);
  } finally {
    releaseRestore?.();
    await guest.close();
  }
});

test('mobile participant actions float over the list and reconnect stays compact', async ({ page, browser }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  let disconnect: (() => Promise<void>) | undefined;
  await page.routeWebSocket(/socket\.io/, route => {
    route.connectToServer();
    disconnect = () => route.close();
  });
  const url = await createRoom(page);
  const guest = await browser.newPage();
  await joinRoom(guest, url);
  await page.locator('.room-dock').getByRole('button', { name: /People/ }).click();
  const invite = page.getByRole('button', { name: 'Invite your people' });
  await invite.waitFor();
  await invite.hover({ trial: true });
  const before = await invite.boundingBox();
  await page.getByLabel('Manage Rahul').click();
  const menu = page.locator('.person-menu > div');
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByText('Make host')).toBeVisible();
  expect(await invite.boundingBox()).toEqual(before);
  await expect(menu.locator('button').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.locator('.participants-panel h3').click();
  await expect(menu).toBeHidden();
  await guest.close();
  await expect(page.locator('.participant-row').getByText('Reconnecting…')).toBeVisible();
  await page.getByLabel('Manage Rahul').click();
  await expect(menu).toBeVisible();
  await expect(menu.getByText('Make host')).toHaveCount(0);
  await page.context().setOffline(true);
  await disconnect?.();
  const banner = page.locator('.connection-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toBeInViewport({ ratio: 1 });
  expect(await banner.evaluate(el => el.clientWidth)).toBeLessThan(200);
});

test('IZO starter prompts populate the composer', async ({ page }) => {
  await createRoom(page);
  await page.getByLabel('Open IZO').click();
  const prompts = page.locator('.inflix-ai-suggestions button');
  await expect(prompts).toHaveCount(11);
  const checkRows = async () => {
    const sizes = await prompts.evaluateAll(buttons => buttons.map(button => button.clientHeight));
    expect(new Set(sizes).size).toBe(1);
  };
  await checkRows();
  const personal = await prompts.allTextContents();
  const input = page.getByLabel('Ask IZO', { exact: true });
  await expect(page.locator('.inflix-ai-composer')).toHaveCSS('background-color', 'rgb(33, 36, 41)');
  for (const prompt of await prompts.all()) {
    await prompt.click();
    await expect(page.getByLabel('Ask IZO', { exact: true })).toHaveValue(await prompt.innerText());
  }
  await page.getByLabel('Switch to Room AI').click();
  await expect(input).toHaveValue('');
  await expect(prompts).toHaveCount(11);
  await checkRows();
  expect(new Set([...personal, ...await prompts.allTextContents()]).size).toBe(22);
  await prompts.first().click();
  const roomDraft = await input.inputValue();
  await page.getByLabel('Switch to Private AI').click();
  await expect(input).toHaveValue(personal[10]);
  await page.getByLabel('Switch to Room AI').click();
  await expect(input).toHaveValue(roomDraft);
  await page.setViewportSize({ width: 360, height: 740 });
  const groups = page.locator('.inflix-ai-prompt-group');
  await expect(groups).toHaveCount(4);
  expect(await groups.evaluateAll(rows => rows.map(row => row.childElementCount))).toEqual([2, 3, 2, 2]);
  await checkRows();
  await prompts.last().click();
  await expect(input).toHaveValue(await prompts.last().innerText());
});

test('narrow phone keeps the room and active call controls usable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await createRoom(page);
  await expect(page.locator('.desktop-gate')).toBeHidden();
  const dock = page.locator('.room-dock');
  await dock.getByRole('button', { name: 'Join with your microphone' }).click();
  const leave = dock.getByRole('button', { name: 'Leave call' });
  await expect(leave).toBeVisible();
  for (const width of [280, 320, 359]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(dock).toBeInViewport({ ratio: 1 });
    await expect(leave).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.room-code')).toBeInViewport({ ratio: 1 });
  }
  await leave.click();
  await dock.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByLabel('Message your room')).toBeVisible();
});

test('room lock follows the host on desktop and phone, with equal People menu targets', async ({ page, browser }) => {
  const url = await createRoom(page);
  const phone = await browser.newPage({ viewport: { width: 320, height: 640 } });
  try {
    await joinRoom(phone, url);
    await page.getByRole('button', { name: 'Room settings' }).click();
    const toggle = page.getByRole('switch', { name: 'Lock room' });
    await toggle.click();
    for (const client of [page, phone]) {
      await expect(client.locator('.room-code .lucide-lock-keyhole')).toBeInViewport();
      await expect(client.locator('.room-code-copy')).toHaveCount(0);
    }
    await phone.evaluate(() => {
      navigator.clipboard.writeText = async () => { document.body.dataset.copied = 'true'; };
    });
    await phone.locator('.room-code').click();
    await expect(phone.locator('.toast')).toHaveText('The host has locked the room.');
    await expect(phone.locator('body')).not.toHaveAttribute('data-copied', 'true');
    await phone.locator('.room-dock').getByRole('button', { name: 'People' }).click();
    await phone.getByText('Invite your people', { exact: true }).click();
    const invite = phone.locator('.share-modal');
    await expect(invite).toContainText('Room locked');
    await expect(invite.getByRole('button', { name: /copy|share/i })).toHaveCount(0);
    await phone.keyboard.press('Escape');
    await toggle.click();
    await expect(phone.locator('.room-code .lucide-lock-keyhole')).toHaveCount(0);
    await expect(page.locator('.room-code-copy')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.locator('.room-dock').getByRole('button', { name: 'People' }).click();
    await page.getByLabel('Manage Rahul').click();
    const actions = page.locator('.person-menu button');
    await expect(actions).toHaveCount(3);
    for (const action of await actions.all()) {
      await action.hover();
      expect(await action.evaluate(el => el.clientWidth === el.parentElement!.clientWidth - 12)).toBe(true);
    }
  } finally {
    await phone.close();
  }
});

test('touch chat stays beside the player on landscape phones', async ({ browser }) => {
  const phone = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 } });
  try {
    await createRoom(phone, 'Alexandra Longname');
    await phone.locator('.room-dock').getByRole('button', { name: 'Chat' }).click();
    const input = phone.getByLabel('Message your room');
    await expect(input).toHaveCSS('font-size', '16px');
    for (const [width, height] of [[667, 375], [740, 360], [844, 390]]) {
      await phone.setViewportSize({ width, height });
      await expect(input).toBeInViewport({ ratio: 0.95 });
      await expect(phone.locator('.room-code')).toBeInViewport();
      await expect.poll(() => phone.evaluate(() =>
        document.querySelector('.player-shell')!.getBoundingClientRect().right <=
        document.querySelector('.drawer-card')!.getBoundingClientRect().left
      )).toBe(true);
    }
  } finally {
    await phone.close();
  }
});

test('IZO keeps all starter questions above the composer on short phones', async ({ page }) => {
  await createRoom(page);
  await page.getByLabel('Open IZO').click();
  const prompts = page.locator('.inflix-ai-suggestions button');
  for (const mode of ['Private', 'Room']) {
    if (mode === 'Room') await page.getByLabel('Switch to Room AI').click();
    for (const [width, height] of [[320, 568], [667, 375], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await expect(prompts).toHaveCount(width <= 640 ? 9 : 11);
      await expect(prompts.first()).toBeInViewport({ ratio: 0.98 });
      await expect(prompts.last()).toBeInViewport({ ratio: 0.98 });
    }
  }
});

test('host handoff reorders People and expanded reactions reach both viewers', async ({ page, browser }) => {
  const url = await createRoom(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await joinRoom(phone, url);
    const viewers = [page, phone];
    for (const client of viewers) {
      await client.locator('.room-dock').getByRole('button', { name: 'People' }).click();
    }
    await page.getByLabel('Manage Rahul').click();
    await page.getByText('Make host', { exact: true }).click();
    for (const client of viewers) {
      const host = client.locator('.participant-row').first();
      await expect(host).toContainText('Rahul');
      await expect(host).toContainText('Room host');
      await client.locator('.room-dock').getByRole('button', { name: 'Chat' }).click();
      await client.getByLabel('Send a reaction').click();
      const picker = client.locator('.emoji-picker');
      await expect(picker).toHaveCSS('height', await client.locator('.chat-composer').evaluate(el => getComputedStyle(el).height));
      await client.getByLabel('More emojis').click();
      await expect(client.getByLabel('React 🎉')).toBeInViewport();
    }
    await phone.getByLabel('React 🤣').tap();
    await expect(page.locator('.floating-reactions')).toContainText('🤣');
    await phone.getByLabel('Send a reaction').tap();
    await phone.getByLabel('More emojis').tap();
    await phone.getByLabel('React 🎉').tap();
    await expect(page.locator('.floating-reactions')).toContainText('🎉');
    for (const client of viewers) {
      await expect(client.locator('.floating-reactions > span')).toHaveCount(1);
      await expect(client.locator('.floating-reactions i')).toHaveCount(18);
      await expect(client.locator('.floating-reactions')).toContainText('Rahul');
    }
  } finally {
    await phone.close();
  }
});

test('phone guest menu stays above IZO', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createRoom(page);
  await page.getByLabel('Open IZO').click();
  await expect(page.locator('.inflix-ai.is-open')).toBeVisible();
  const messages = page.locator('.inflix-ai-messages');
  expect(await messages.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.locator('.room-account-button').click();
  for (const label of ['Sign in', 'Leave room']) {
    await expect(page.locator('.room-guest-options').getByText(label).locator('svg')).toBeVisible();
  }
  await page.locator('.room-guest-options').getByText('Leave room').click();
  await expect(page.locator('.leave-room-modal')).toBeVisible();
});

test('every reaction produces one matching wave on desktop and phone', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const url = await createRoom(page);
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const viewers = [page, phone];
  const emojis: string[] = JSON.parse(readFileSync('backend/src/reactions.json', 'utf8'));
  try {
    await joinRoom(phone, url);
    for (const viewer of viewers) {
      await viewer.locator('.room-dock').getByRole('button', { name: 'Chat' }).click();
      await viewer.locator('.floating-reactions').evaluate(layer => {
        layer.setAttribute('data-events', '0');
        new MutationObserver(records => {
          const added = records.flatMap(record => Array.from(record.addedNodes)).filter(node => node instanceof HTMLElement);
          layer.setAttribute('data-events', String(Number(layer.getAttribute('data-events')) + added.length));
        }).observe(layer, { childList: true });
      });
    }
    let count = 0;
    for (const sender of viewers) {
      for (const [i, emoji] of emojis.entries()) {
        const select = async (name: string) => {
          const target = sender.getByRole('button', { name, exact: true });
          if (sender === phone) await target.tap();
          else await target.click();
        };
        await select('Send a reaction');
        if (i >= 6) await select('More emojis');
        await select('React ' + emoji);
        count++;
        const waves = await Promise.all(viewers.map(async viewer => {
          const layer = viewer.locator('.floating-reactions');
          await expect(layer).toHaveAttribute('data-events', String(count));
          const wave = layer.locator('span').filter({ hasText: emoji });
          await expect(wave).toHaveCount(1);
          await expect(wave.locator('i')).toHaveCount(18);
          return wave.evaluate(el => ({
            id: el.dataset.reactionId,
            paths: Array.from(el.querySelectorAll('i'), icon => [icon.style.cssText, getComputedStyle(icon).animationName]),
          }));
        }));
        expect(waves[0].id).toBeTruthy();
        expect(waves[0].paths.every(path => path[1] === 'reaction-wave')).toBe(true);
        expect(waves[1]).toEqual(waves[0]);
      }
    }
    for (const viewer of viewers) {
      await expect(viewer.locator('.floating-reactions > span')).toHaveCount(0);
      await expect(viewer.locator('.floating-reactions')).toHaveAttribute('data-events', '36');
    }
    await page.getByRole('button', { name: 'Room settings' }).click();
    await page.getByRole('button', { name: 'End room for everyone' }).click();
    await page.getByRole('button', { name: 'End room', exact: true }).click();
    for (const viewer of viewers) {
      await expect(viewer.locator('.toast')).toContainText('ended this watch party');
      await expect(viewer.locator('.toast')).toHaveCSS('border-radius', '999px');
    }
  } finally {
    await phone.close();
  }
});


test('removing active P2P media releases its local URL and allows re-adding', async ({
  page,
  browser,
}) => {
  const roomUrl = await createRoom(page);
  const context = await browser.newContext({ permissions: [] });

  try {
    const guest = await context.newPage();
    await joinRoom(guest, roomUrl);

    await page.getByRole('button', { name: 'Dive IN' }).click();
    await page.getByRole('tab', { name: 'Play without uploading' }).click();
    await page.getByLabel('Video or song').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Add to our queue' }).click();

    await currentTitle(page, 'flower');

    const hostVideo = page.locator('.player-screen video');
    const guestVideo = guest.locator('.player-screen video');

    await expect.poll(
      () => guestVideo.evaluate((el: HTMLVideoElement) =>
        el.src.includes('/p2p/') && el.readyState >= 3),
      { timeout: 30_000 },
    ).toBe(true);

    const oldSrc = await hostVideo.evaluate(
      (el: HTMLVideoElement) => el.src,
    );

    expect(oldSrc.startsWith('blob:')).toBe(true);

    await page.getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).last().click();

    for (const video of [hostVideo, guestVideo]) {
      await expect.poll(() =>
        video.evaluate((el: HTMLVideoElement) =>
          !el.paused && el.currentTime > 0),
      ).toBe(true);
    }

    await page.getByRole('button', {
      name: 'Remove flower',
      exact: true,
    }).click();

    for (const client of [page, guest]) {
      await expect(client.getByRole('heading', {
        name: 'So, what are we watching tonight?',
      })).toBeVisible();
    }

    await expect.poll(() => page.evaluate(async (src) => {
      try {
        await fetch(src);
        return false;
      } catch {
        return true;
      }
    }, oldSrc)).toBe(true);

    await page.getByRole('button', { name: 'Dive IN' }).click();
    await page.getByRole('tab', { name: 'Play without uploading' }).click();
    await page.getByLabel('Video or song').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Add to our queue' }).click();

    await currentTitle(page, 'flower');

    await expect.poll(
      () => guestVideo.evaluate((el: HTMLVideoElement) =>
        el.src.includes('/p2p/') && el.readyState >= 3),
      { timeout: 30_000 },
    ).toBe(true);

    const newSrc = await hostVideo.evaluate(
      (el: HTMLVideoElement) => el.src,
    );

    expect(newSrc.startsWith('blob:')).toBe(true);
    expect(newSrc).not.toBe(oldSrc);
  } finally {
    await context.close();
  }
});


test('IZO aborts pending attachment downloads when the conversation unmounts', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    const audit = {
      started: 0,
      aborted: 0,
    };

    Object.assign(window, { __izoAttachmentAudit: audit });

    window.fetch = (input, init) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL ? input.href : input.url;

      if (!url.includes('/api/ai/attachment?')) {
        return originalFetch(input, init);
      }

      audit.started++;

      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;

        const abort = () => {
          audit.aborted++;
          reject(new DOMException('Aborted', 'AbortError'));
        };

        if (signal?.aborted) {
          abort();
        } else {
          signal?.addEventListener('abort', abort, { once: true });
        }
      });
    };
  });

  await page.route('**/api/ai/session?*', async (route) => {
    const mode = new URL(route.request().url())
      .searchParams.get('mode') || 'private';

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        revision: 'attachment-test-v1',
        session: {
          id: 'attachment-test-session',
          mode,
          version: 1,
          messages: [{
            id: 'attachment-test-message',
            role: 'user',
            content: 'Test attachment',
            attachmentIds: ['test-attachment'],
            createdAt: Date.now(),
          }],
        },
      }),
    });
  });

  const roomUrl = await createRoom(page);
  await page.getByLabel('Open IZO').click();

  const readAudit = () => page.evaluate(() =>
    (window as unknown as {
      __izoAttachmentAudit: {
        started: number;
        aborted: number;
      };
    }).__izoAttachmentAudit,
  );

  await expect.poll(async () =>
    (await readAudit()).started,
  ).toBeGreaterThan(0);

  const before = await readAudit();
  expect(before.started).toBeGreaterThan(before.aborted);

  await page.locator('.room-account-button').click();

  await page.locator('.room-guest-options')
    .getByText('Leave room', { exact: true }).click();

  await expect(page.locator('.leave-room-modal')).toBeVisible();

  await page.getByRole('dialog')
    .getByRole('button', { name: 'Leave room', exact: true })
    .click();

  await expect(page).not.toHaveURL(roomUrl);
  await expect(page.locator('.inflix-ai')).toHaveCount(0);

  await expect.poll(async () => {
    const audit = await readAudit();
    return audit.started >= before.started &&
      audit.aborted === audit.started;
  }).toBe(true);
});

for (const networkDelayMs of [0, 400]) {
test(`native video maintains precise playback synchronization (${networkDelayMs}ms delay)`, async ({ page: host, browser }) => {
  let delayedCommands = 0;
  let forwardedCommands = 0;

  if (networkDelayMs > 0) {
    await host.routeWebSocket(/socket\.io/, (route) => {
      const server = route.connectToServer();

      route.onMessage((message) => {
        if (
          typeof message === 'string' &&
          message.includes('"playback:update"')
        ) {
          delayedCommands++;

          setTimeout(() => {
            forwardedCommands++;
            server.send(message);
          }, networkDelayMs);

          return;
        }

        server.send(message);
      });
    });
  }

  const guestContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });

  try {
    const guest = await guestContext.newPage();

    await host.route('https://media.example.test/flower.mp4', serveMedia);
    await guest.route('https://media.example.test/flower.mp4', serveMedia);

    await createRoom(host, 'Precision Host');
    await joinRoom(guest, host.url(), 'Precision Guest');
    await addFixture(host);

    await currentTitle(guest, 'A moment in the garden');

    const hostVideo = host.locator('.player-screen video');
    const guestVideo = guest.locator('.player-screen video');

    await expect.poll(() =>
      guestVideo.evaluate((video: HTMLVideoElement) => video.readyState)
    ).toBeGreaterThanOrEqual(2);

    const measureDrift = async () => {
      const [a, b] = await Promise.all([
        hostVideo.evaluate((video: HTMLVideoElement) => ({
          time: video.currentTime,
          measuredAt: Date.now(),
          paused: video.paused,
          rate: video.playbackRate,
        })),
        guestVideo.evaluate((video: HTMLVideoElement) => ({
          time: video.currentTime,
          measuredAt: Date.now(),
          paused: video.paused,
          rate: video.playbackRate,
        })),
      ]);

      const now = Math.max(a.measuredAt, b.measuredAt);

      const position = (sample: typeof a) =>
        sample.time + (
          sample.paused
            ? 0
            : (now - sample.measuredAt) * sample.rate / 1000
        );

      return Math.round(
        Math.abs(position(a) - position(b)) * 1000
      );
    };

    await host.getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).last().click();

    await expect.poll(() =>
      hostVideo.evaluate((video: HTMLVideoElement) => video.paused)
    ).toBe(false);

    await expect.poll(() =>
      guestVideo.evaluate((video: HTMLVideoElement) => video.paused)
    ).toBe(false);

    await expect.poll(measureDrift, {
      timeout: 5000,
      intervals: [100, 200, 300],
    }).toBeLessThanOrEqual(200);

    const samples: number[] = [];

    for (let i = 0; i < 10; i++) {
      samples.push(await measureDrift());
      await host.waitForTimeout(200);
    }

    const average = Math.round(
      samples.reduce((sum, value) => sum + value, 0) / samples.length
    );

    console.log('Playback precision:', {
      samplesMs: samples,
      averageMs: average,
      maximumMs: Math.max(...samples),
    });

    expect(average).toBeLessThanOrEqual(200);
    expect(Math.max(...samples)).toBeLessThanOrEqual(350);

    // Pause both devices and verify their positions agree.
    await host.getByRole('button', {
      name: 'Pause for everyone',
      exact: true,
    }).last().click();

    for (const video of [hostVideo, guestVideo]) {
      await expect.poll(() =>
        video.evaluate((el: HTMLVideoElement) => el.paused)
      ).toBe(true);
    }

    await expect.poll(measureDrift).toBeLessThanOrEqual(150);
    console.log('Paused drift:', await measureDrift(), 'ms');

    // Return to the beginning to avoid reaching the fixture's end.
    await host.getByRole('slider', {
      name: 'Seek for everyone',
    }).fill('0');

    for (const video of [hostVideo, guestVideo]) {
      await expect.poll(() =>
        video.evaluate((el: HTMLVideoElement) => el.currentTime)
      ).toBeLessThanOrEqual(0.15);
    }

    // Resume and verify both players converge again.
    await host.getByRole('button', {
      name: 'Play for everyone',
      exact: true,
    }).last().click();

    for (const video of [hostVideo, guestVideo]) {
      await expect.poll(() =>
        video.evaluate((el: HTMLVideoElement) => el.paused)
      ).toBe(false);
    }

    await expect.poll(measureDrift, {
      timeout: 5000,
      intervals: [100, 200, 300],
    }).toBeLessThanOrEqual(200);

    console.log('Resume drift:', await measureDrift(), 'ms');

    // Simulate a guest falling behind or jumping ahead.
    const injectedDrift = await guestVideo.evaluate(
      (el: HTMLVideoElement) => {
        const before = el.currentTime;
        el.currentTime = before + 1.5;
        return Math.abs(el.currentTime - before);
      },
    );

    expect(injectedDrift).toBeGreaterThanOrEqual(1);

    const recoveryStarted = Date.now();

    await expect.poll(measureDrift, {
      timeout: 5000,
      intervals: [100, 150, 200],
    }).toBeLessThanOrEqual(200);

    console.log('Drift recovery:', {
      injectedDriftMs: Math.round(injectedDrift * 1000),
      recoveryMs: Date.now() - recoveryStarted,
      remainingDriftMs: await measureDrift(),
    });

    if (networkDelayMs > 0) {
      expect(delayedCommands).toBeGreaterThanOrEqual(4);
      await expect.poll(() => forwardedCommands)
        .toBe(delayedCommands);
    }

    console.log('Network simulation:', {
      networkDelayMs,
      delayedCommands,
      forwardedCommands,
    });

  } finally {
    await guestContext.close();
  }
});
}

test('chat message appears immediately during delayed message delivery', async ({
  page,
  browser,
}) => {
  let intercepted = 0;
  let forwarded = 0;

  await page.routeWebSocket(/socket\.io/, (route) => {
    const server = route.connectToServer();

    route.onMessage((message) => {
      if (
        typeof message === 'string' &&
        message.includes('"chat:send"')
      ) {
        intercepted++;

        setTimeout(() => {
          forwarded++;
          server.send(message);
        }, 2000);

        return;
      }

      server.send(message);
    });
  });

  const url = await createRoom(page);
  const context = await browser.newContext();

  try {
    const guest = await context.newPage();
    await joinRoom(guest, url);

    for (const participant of [page, guest]) {
      await participant
        .getByRole('navigation', { name: 'Room controls' })
        .getByRole('button', { name: 'Chat', exact: true })
        .click();
    }

    const composer = page.getByRole('textbox', {
      name: 'Message your room',
    });

    const sendButton = page.getByRole('button', {
      name: 'Send message',
      exact: true,
    });

    await composer.fill('Jigggy');

    await composer.evaluate((input: HTMLInputElement) => {
      input.form!.addEventListener('submit', () => {
        const started = performance.now();

        const measure = () => {
          const bubble = Array.from(
            document.querySelectorAll('.chat-messages .own p')
          ).find(element => element.textContent === 'Jigggy');

          if (input.value === '' && bubble) {
            input.dataset.clearLatency = String(
              performance.now() - started
            );
          } else if (performance.now() - started < 2000) {
            requestAnimationFrame(measure);
          }
        };

        requestAnimationFrame(measure);
      }, { once: true, capture: true });
    });

    await sendButton.click();

    await expect(composer).toHaveValue('', {
      timeout: 500,
    });

    await expect(composer).toHaveAttribute(
      'data-clear-latency', /.+/
    );

    const latency = Number(
      await composer.getAttribute('data-clear-latency')
    );

    console.log('Actual message appearance and composer clearance:', latency, 'ms');

    expect(latency).toBeLessThan(100);

    expect(intercepted).toBe(1);
    expect(forwarded).toBe(0);

    await expect(
      sendButton.locator('.spin')
    ).toHaveCount(0);

    await expect(
      page.locator('.chat-messages')
        .getByText('Jigggy', { exact: true })
    ).toBeVisible();

    await expect(
      guest.locator('.chat-messages')
        .getByText('Jigggy', { exact: true })
    ).toHaveCount(0);

    expect(forwarded).toBe(0);

    await composer.fill('Next message');

    await expect(
      guest.locator('.chat-messages')
        .getByText('Jigggy', { exact: true })
    ).toBeVisible();

    await expect(
      page.locator('.chat-messages')
        .getByText('Jigggy', { exact: true })
    ).toHaveCount(1);

    await expect(composer).toHaveValue('Next message');
    await expect(sendButton).toBeEnabled();

    expect(forwarded).toBe(1);

    console.log('Chat delivery confirmed by server.');
  } finally {
    await context.close();
  }
});

test('failed chat preserves the message and next draft during retry', async ({
  page,
  browser,
}) => {
  let rejected = 0;
  const submittedIds: string[] = [];

  await page.routeWebSocket(/socket\.io/, (route) => {
    const server = route.connectToServer();

    route.onMessage((message) => {
      if (typeof message === 'string') {
        const match = message.match(
          /^42(\d+)(\["chat:send",.*\])$/
        );

        if (match) {
          const [, payload] = JSON.parse(match[2]);
          submittedIds.push(payload.id);

          if (rejected === 0) {
            rejected++;

            setTimeout(() => {
              route.send(
                `43${match[1]}${JSON.stringify([{
                  ok: false,
                  error: 'Message could not be sent. Please try again.',
                }])}`
              );
            }, 1000);

            return;
          }
        }
      }

      server.send(message);
    });
  });

  const url = await createRoom(page);
  const context = await browser.newContext();

  try {
    const guest = await context.newPage();
    await joinRoom(guest, url);

    for (const participant of [page, guest]) {
      await participant
        .getByRole('navigation', { name: 'Room controls' })
        .getByRole('button', { name: 'Chat', exact: true })
        .click();
    }

    const composer = page.getByRole('textbox', {
      name: 'Message your room',
    });

    const sendButton = page.getByRole('button', {
      name: 'Send message',
      exact: true,
    });

    const senderBubble = page.locator('.chat-messages')
      .getByText('Recover this message', { exact: true });

    const guestBubble = guest.locator('.chat-messages')
      .getByText('Recover this message', { exact: true });

    const retryButton = page.getByRole('button', {
      name: 'Retry message: Recover this message',
      exact: true,
    });

    await composer.fill('Recover this message');
    await sendButton.click();

    await expect(composer).toHaveValue('', {
      timeout: 500,
    });

    await expect(senderBubble).toBeVisible({
      timeout: 500,
    });

    await composer.fill('My next message');

    await expect(retryButton).toBeVisible();
    await expect(composer).toHaveValue('My next message');
    await expect(senderBubble).toHaveCount(1);
    await expect(guestBubble).toHaveCount(0);

    expect(rejected).toBe(1);

    await retryButton.click();

    await expect(guestBubble).toBeVisible();
    await expect(retryButton).toHaveCount(0);
    await expect(senderBubble).toHaveCount(1);
    await expect(guestBubble).toHaveCount(1);
    await expect(composer).toHaveValue('My next message');

    expect(submittedIds).toHaveLength(2);
    expect(submittedIds[0]).toBeTruthy();
    expect(submittedIds[1]).toBe(submittedIds[0]);

    await sendButton.click();

    await expect(
      guest.locator('.chat-messages')
        .getByText('My next message', { exact: true })
    ).toBeVisible();

    await expect(composer).toHaveValue('');

    console.log('Failed message recovered with original ID.');
    console.log('Next draft preserved and delivered.');
  } finally {
    await context.close();
  }
});


test('chat recovers a lost acknowledgment without duplicate messages', async ({
  page,
  browser,
}) => {
  let submissions = 0;
  let droppedAck = 0;
  let droppedState = 0;
  let firstAckId = '';
  let messageId = '';
  const submittedIds: string[] = [];

  await page.routeWebSocket(/socket\.io/, (route) => {
    const server = route.connectToServer();

    route.onMessage((message) => {
      if (typeof message === 'string') {
        const match = message.match(
          /^42(\d+)(\["chat:send",.*\])$/
        );

        if (match) {
          const [, payload] = JSON.parse(match[2]);

          if (payload.text === 'Lost acknowledgment test') {
            submissions++;
            submittedIds.push(payload.id);

            if (submissions === 1) {
              firstAckId = match[1];
              messageId = payload.id;
            }
          }
        }
      }

      server.send(message);
    });

    server.onMessage((message) => {
      if (typeof message === 'string') {
        if (
          firstAckId &&
          message.startsWith(`43${firstAckId}[`) &&
          droppedAck === 0
        ) {
          droppedAck++;
          return;
        }

        if (
          submissions === 1 &&
          message.includes('"room:state"') &&
          message.includes(messageId)
        ) {
          droppedState++;
          return;
        }
      }

      route.send(message);
    });
  });

  const url = await createRoom(page);
  const context = await browser.newContext();

  try {
    const guest = await context.newPage();
    await joinRoom(guest, url);

    for (const participant of [page, guest]) {
      await participant
        .getByRole('navigation', { name: 'Room controls' })
        .getByRole('button', { name: 'Chat', exact: true })
        .click();
    }

    const composer = page.getByRole('textbox', {
      name: 'Message your room',
    });

    const senderBubble = page.locator('.chat-messages')
      .getByText('Lost acknowledgment test', { exact: true });

    const guestBubble = guest.locator('.chat-messages')
      .getByText('Lost acknowledgment test', { exact: true });

    await composer.fill('Lost acknowledgment test');

    await page.getByRole('button', {
      name: 'Send message',
      exact: true,
    }).click();

    await expect(composer).toHaveValue('', {
      timeout: 500,
    });

    await expect(senderBubble).toBeVisible({
      timeout: 500,
    });

    await expect(guestBubble).toBeVisible();

    await expect.poll(() => droppedAck).toBe(1);
    await expect.poll(() => droppedState).toBeGreaterThan(0);

    await expect.poll(() => submissions, {
      timeout: 12000,
    }).toBe(2);

    expect(submittedIds[0]).toBeTruthy();
    expect(submittedIds[1]).toBe(submittedIds[0]);

    await expect(senderBubble).toHaveCount(1);
    await expect(guestBubble).toHaveCount(1);
    await expect(composer).toHaveValue('');

    console.log('Lost acknowledgment recovered using original ID.');
    console.log('Submission attempts:', submissions);
    console.log('Duplicate messages: 0');
  } finally {
    await context.close();
  }
});
