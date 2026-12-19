import { currentTitle } from './currentTitle';
import { test, expect, type Page, type Route } from '@playwright/test';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const base = process.env.inflix_URL || '';
const mediaBytes = readFileSync(path.resolve('tests/fixtures/flower.mp4'));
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
async function enter(page: Page, name: string, url?: string) {
  await page.route('https://media.example.test/flower.mp4', serveMedia);
  if (url) {
    await page.goto(url);
    await page.getByLabel('Your name').fill(name);
    await page.getByRole('button', { name: 'Let me in' }).click();
  } else {
    await page.goto(`${base}/`);
    await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
    await page.getByLabel('Your name').fill(name);
    await page.getByRole('button', { name: 'Create my room' }).click();
    await expect(page).toHaveURL(/\/room\/[A-Z2-9]{6}$/);
  }
  await expect(page.getByRole('button', { name: /^Turn camera (on|off)$/ })).toBeEnabled();
}
async function addVideo(page: Page, title: string) {
  await page
    .getByRole('button', { name: /Add media|Dive IN/ })
    .first()
    .click();
  await page.getByLabel('Media link').fill('https://media.example.test/flower.mp4');
  await page.getByLabel('Give it a title').fill(title);
  await page.getByRole('button', { name: 'Add to our queue' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function joinCallWithCamera(page: Page) {
  await page.getByRole('button', { name: 'Join with your microphone', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Turn camera on' }).click();
  await expect(page.getByRole('button', { name: 'Turn camera off' })).toBeVisible();
}
async function expectCamera(viewer: Page, name: string) {
  const video = viewer.locator('.person-tile').filter({ hasText: name }).locator('video');
  await expect(video).toHaveClass(/has-camera/, { timeout: 30_000 });
  await expect
    .poll(
      () =>
        video.evaluate(
          (el: HTMLVideoElement) => el.readyState >= 2 && el.videoWidth > 0 && !el.paused,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

// Vercel ends every WebSocket after about five minutes and the app reconnects. This waits for
// a real one, so it takes about six minutes and runs only when asked, against a deployment:
// inflix_URL=https://adda.advitiyaranjan.in inflix_LIVE_RECONNECT=1
test('the owner keeps the room, permissions, and the call through a real hosting reconnect', async ({
  browser,
}) => {
  test.skip(
    !base || !process.env.inflix_LIVE_RECONNECT,
    'set inflix_URL to a deployment and inflix_LIVE_RECONNECT=1',
  );
  test.setTimeout(10 * 60_000);
  const open = async () => {
    const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const page = await context.newPage();
    const sockets: { opened: number; closed?: number }[] = [];
    page.on('websocket', (ws) => {
      if (!ws.url().includes('/api/socket')) return;
      const entry: { opened: number; closed?: number } = { opened: Date.now() };
      sockets.push(entry);
      ws.on('close', () => (entry.closed = Date.now()));
    });
    return { page, sockets };
  };
  const host = await open(),
    guest = await open();
  await enter(host.page, 'Asha');
  await enter(guest.page, 'Bina', host.page.url());

  // Before the reconnect: the guest may add to the queue, there's a video, and a call is on.
  await host.page.locator('.room-dock').getByRole('button', { name: /People/ }).click();
  await host.page.getByLabel('Manage Bina').click();
  await host.page.getByRole('button', { name: 'Let them add to queue' }).click();
  await expect(guest.page.getByRole('button', { name: 'Add media' })).toBeVisible();
  await addVideo(host.page, 'After the reconnect');
  for (const p of [host.page, guest.page]) await joinCallWithCamera(p);
  await expectCamera(host.page, 'Bina');
  await expectCamera(guest.page, 'Asha');

  // Wait for hosting to close each person's connection and the app to reconnect.
  for (const [name, who] of [
    ['host', host],
    ['guest', guest],
  ] as const) {
    await expect
      .poll(() => who.sockets.length, { timeout: 8 * 60_000, intervals: [5_000] })
      .toBeGreaterThanOrEqual(2);
    const [first, second] = who.sockets;
    console.log(
      `${name}: connection closed after ${((first.closed! - first.opened) / 1000).toFixed(0)}s, ` +
        `reconnected ${((second.opened - first.closed!) / 1000).toFixed(1)}s later`,
    );
  }
  for (const p of [host.page, guest.page])
    await expect(p.getByRole('button', { name: /^Turn camera (on|off)$/ })).toBeEnabled();

  // The owner is still the owner, on both screens.
  await expect(host.page.getByRole('button', { name: 'Room settings' })).toBeVisible();
  await expect(guest.page.getByRole('button', { name: 'Room settings' })).toHaveCount(0);
  for (const p of [host.page, guest.page]) {
    await p.locator('.room-dock').getByRole('button', { name: /People/ }).click();
    await expect(p.locator('.participant-row').filter({ hasText: 'Asha' })).toContainText(
      'Room host',
    );
  }
  // The guest kept queue access, but still doesn't have the remote.
  await expect(guest.page.getByRole('button', { name: 'Add media' })).toBeVisible();
  await expect(
    guest.page.getByRole('button', { name: 'Play for everyone', exact: true }).last(),
  ).toBeDisabled();
  // The owner's controls still reach everyone.
  await host.page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await expect
    .poll(() =>
      guest.page.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.paused),
    )
    .toBe(false);
  // And the call carried on through the reconnect.
  await expect(host.page.locator('.call-audio-anchors .tile-top').filter({ hasText: /In the call|Speaking/ })).toHaveCount(2);
  await expectCamera(host.page, 'Bina');
  await expectCamera(guest.page, 'Asha');
  for (const who of [host, guest]) await who.page.context().close();
});

// Needs a server that can drop every socket, such as tests/support/prod-like-server.js
// (inflix_DROP_URL=http://localhost:3001/api/test/drop-all).
test('the owner stays in the room when the server is briefly busy after a reconnect', async ({
  browser,
}) => {
  test.skip(!process.env.inflix_DROP_URL, 'needs a server that can drop all sockets');
  test.setTimeout(90_000);
  const [host, guest] = await Promise.all(
    [0, 1].map(async () => (await browser.newContext()).newPage()),
  );
  await enter(host, 'Asha');
  await enter(guest, 'Bina', host.url());
  // Longer than one rejoin attempt waits for the room, so the first attempt fails as "busy".
  await fetch(`${process.env.inflix_DROP_URL}?busyMs=15000`, { method: 'POST' });
  await host.waitForTimeout(20_000);
  for (const p of [host, guest]) {
    await expect(p.getByRole('heading', { name: 'Your people are waiting.' })).toHaveCount(0);
    await expect(p.getByRole('button', { name: /^Turn camera (on|off)$/ })).toBeEnabled();
  }
  await expect(host.getByRole('button', { name: 'Room settings' })).toBeVisible();
  await addVideo(host, 'Still the host');
  await currentTitle(guest, 'Still the host');
  await guest.locator('.room-dock').getByRole('button', { name: /People/ }).click();
  await expect(guest.locator('.participant-row').filter({ hasText: 'Asha' })).toContainText(
    'Room host',
  );
  for (const p of [host, guest]) await p.context().close();
});

test('the player fills the screen height, and fullscreen controls hide after 10 seconds', async ({
  page,
}) => {
  await enter(page, 'Asha');
  const screen = (await page.locator('.player-screen').boundingBox())!;
  expect(screen.height).toBeGreaterThan((screen.width * 9) / 16 + 50);
  await addVideo(page, 'Big screen');
  await page.getByRole('button', { name: 'Fullscreen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  const shell = page.locator('.player-shell');
  await expect(shell).not.toHaveClass(/controls-hidden/);
  await expect(shell).toHaveClass(/controls-hidden/, { timeout: 13_000 });
  await page.mouse.move(200, 200);
  await page.mouse.move(300, 300);
  await expect(shell).not.toHaveClass(/controls-hidden/);
});

test('after a refresh the video carries on from where the room was', async ({ page }) => {
  await enter(page, 'Asha');
  await addVideo(page, 'Carry on');
  const video = page.locator('.player-screen video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(4);
  await page.locator('.seek-bar').fill('3');
  await page.waitForTimeout(500);
  // The video is slow to load after the refresh, and play is pressed before it has.
  await page.unroute('https://media.example.test/flower.mp4');
  await page.route('https://media.example.test/flower.mp4', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await serveMedia(route);
  });
  await page.reload();
  await expect(page.getByRole('button', { name: /^Turn camera (on|off)$/ })).toBeEnabled();
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 })
    .toBeGreaterThan(2.9);
});

test('where fullscreen is unavailable (iPhone) the player covers the window, and skips 5 seconds', async ({
  page,
}) => {
  await page.addInitScript(() => {
    // @ts-expect-error iPhone Safari has no element fullscreen.
    delete Element.prototype.requestFullscreen;
    // @ts-expect-error
    delete Element.prototype.webkitRequestFullscreen;
  });
  await enter(page, 'Asha');
  await addVideo(page, 'Phone screen');
  const video = page.locator('.player-screen video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(4);
  await page.getByRole('button', { name: 'Forward 5 seconds' }).click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(4);
  await page.getByRole('button', { name: 'Back 5 seconds' }).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeLessThan(1);

  await page.getByRole('button', { name: 'Fullscreen' }).click();
  const shell = page.locator('.player-shell');
  await expect(shell).toHaveClass(/is-pinned/);
  const box = (await shell.boundingBox())!;
  expect(box).toMatchObject({ x: 0, y: 0, width: 1440, height: 1024 });
  await expect(page.locator('.fs-chat')).toBeVisible();
  await page.getByRole('button', { name: 'Exit fullscreen' }).click();
  await expect(shell).not.toHaveClass(/is-pinned/);
});

test('a new message or a friend on the call pops up, with a way to open the chat or join', async ({
  page,
  browser,
}) => {
  await enter(page, 'Asha');
  const guest = await (await browser.newContext()).newPage();
  await enter(guest, 'Bina', page.url());
  await page.locator('.room-dock').getByRole('button', { name: /Queue/ }).click();

  await guest.locator('.room-dock').getByText('Chat').click();
  await guest.getByRole('textbox', { name: 'Message your room' }).fill('Popcorn ready?');
  await guest.getByRole('button', { name: 'Send message', exact: true }).click();
  const notice = page.locator('.notice-chat');
  await expect(notice).toContainText('Bina');
  await expect(notice).toContainText('Popcorn ready?');
  await expect(page.getByRole('tab', { name: /Chat/ })).toContainText('1');
  await notice.locator('.notice-body').click();
  await expect(page.getByRole('tab', { name: /Chat/ })).toHaveAttribute('aria-selected', 'true');
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Chat/ })).not.toContainText('1');
  // With the chat open there's nothing to pop up.
  await guest.getByRole('textbox', { name: 'Message your room' }).fill('Starting now');
  await guest.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.locator('.chat-panel').getByText('Starting now')).toBeVisible();
  await expect(page.locator('.notice-chat')).toHaveCount(0);

  await guest.getByRole('button', { name: 'Join with your microphone', exact: true }).click();
  const callNotice = page.locator('.notice-call');
  await expect(callNotice).toContainText('Bina joined the call');
  await callNotice.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toBeVisible();
  await expect(callNotice).toHaveCount(0);

  // Someone arriving while a call is on hears about it.
  const late = await (await browser.newContext()).newPage();
  await enter(late, 'Chand', page.url());
  await expect(late.locator('.notice-call')).toContainText('Asha and Bina are on the call');
});

test('chat fills its panel, the Video tab shows friends, and fullscreen has a see-through chat', async ({
  page,
  browser,
}) => {
  await enter(page, 'Asha');
  const guest = await (await browser.newContext()).newPage();
  await enter(guest, 'Bina', page.url());
  await guest.locator('.room-dock').getByText('Chat').click();
  await expect(page.getByText('A place for the running commentary.')).toHaveCount(0);

  // The Video tab: everyone's tile, video only (their sound plays from the main tiles).
  await page.locator('.room-dock').getByRole('button', { name: 'Video' }).click();
  const tiles = page.locator('.video-panel .person-tile');
  await expect(tiles).toHaveCount(2);
  await expect(page.locator('.video-panel audio')).toHaveCount(0);

  // Fullscreen: chat over the video, reactions, and a way to tuck it away.
  await addVideo(page, 'Movie night');
  await page.getByRole('button', { name: 'Fullscreen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  const fsChat = page.locator('.fs-chat');
  await expect(fsChat).toBeVisible();
  await page.getByLabel('Chat while watching').fill('Best scene!');
  await page.keyboard.press('Enter');
  await expect(guest.getByText('Best scene!', { exact: true })).toBeVisible();
  await expect(fsChat.getByText('Best scene!')).toBeVisible();
  await guest.getByRole('textbox', { name: 'Message your room' }).fill('Agreed');
  await guest.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(fsChat.getByText('Agreed')).toBeVisible();
  await fsChat.getByRole('button', { name: 'React 🔥' }).click();
  await expect(page.locator('.fs-reactions')).toContainText('🔥');
  await page.getByRole('button', { name: 'Hide chat' }).click();
  await expect(fsChat).toHaveCount(0);
  await page.getByRole('button', { name: 'Show chat' }).click();
  await expect(fsChat).toBeVisible();
  await guest.context().close();
});

test('only the host controls media, and can let someone add to the queue', async ({
  page,
  browser,
}) => {
  await enter(page, 'Asha');
  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await enter(guest, 'Bina', page.url());

  await expect(guest.getByRole('button', { name: 'Dive IN' })).toHaveCount(0);
  await page.locator('.room-dock').getByRole('button', { name: /People/ }).click();
  await page.getByLabel('Manage Bina').click();
  await page.getByRole('button', { name: 'Let them add to queue' }).click();
  await expect(guest.getByRole('button', { name: 'Dive IN' })).toBeEnabled();

  await addVideo(guest, 'Bina’s pick');
  await currentTitle(page, 'Bina’s pick');
  // Queue access doesn't include the remote.
  await expect(
    guest.getByRole('button', { name: 'Play for everyone', exact: true }).last(),
  ).toBeDisabled();
  await expect(guest.getByRole('button', { name: 'Remove Bina’s pick' })).toHaveCount(0);

  await page.locator('.room-dock').getByText('People').click();
  await page.getByLabel('Manage Bina').click();
  await page.getByRole('button', { name: 'Stop queue access' }).click();
  await expect(guest.getByRole('button', { name: 'Add media' })).toHaveCount(0);
  await guestContext.close();
});

test('room header, player and dock remain accessible at short desktop heights', async ({ page }) => {
  await enter(page, 'Asha');
  for (const height of [640, 480]) {
    await page.setViewportSize({ width: 1440, height });
    await page.mouse.wheel(0, 2000);
    await expect(page.locator('.room-header')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.room-dock')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.player-screen')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(height);
  }
});

test('playback stays within a few frames across viewers', async ({ page, browser }) => {
  await enter(page, 'Asha');
  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  await enter(guest, 'Bina', page.url());
  await addVideo(page, 'In sync');
  for (const p of [page, guest])
    await expect
      .poll(() =>
        p.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.readyState),
      )
      .toBeGreaterThanOrEqual(3);
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await page.waitForTimeout(5000);
  const gaps: number[] = [];
  for (let i = 0; i < 5; i++) {
    const [a, b] = await Promise.all(
      [page, guest].map((p) =>
        p.locator('.player-screen video').evaluate((el: HTMLVideoElement) => el.currentTime),
      ),
    );
    gaps.push(Math.abs(a - b));
    await page.waitForTimeout(300);
  }
  gaps.sort((x, y) => x - y);
  console.log('sync gaps (s):', gaps.map((g) => g.toFixed(3)).join(', '));
  expect(gaps[2]).toBeLessThan(0.1);
  await guestContext.close();
});

// A stand-in for the browser's screen lock that counts what the page holds.
function fakeWakeLock() {
  const wake = { held: 0, last: null as null | { release(): Promise<void> } };
  (window as any).__wake = wake;
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async () => {
        const sentinel = Object.assign(new EventTarget(), {
          released: false,
          async release() {
            if (sentinel.released) return;
            sentinel.released = true;
            wake.held--;
            sentinel.dispatchEvent(new Event('release'));
          },
        });
        wake.held++;
        wake.last = sentinel;
        return sentinel;
      },
    },
  });
}
const held = (page: Page) => page.evaluate(() => (window as any).__wake.held);

test('the screen is kept on for everyone while something plays', async ({ page, browser }) => {
  await page.addInitScript(fakeWakeLock);
  await enter(page, 'Asha');
  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.addInitScript(fakeWakeLock);
  await enter(guest, 'Bina', page.url());
  await addVideo(page, 'Movie night');
  expect(await held(page)).toBe(0);
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  for (const p of [page, guest]) await expect.poll(() => held(p)).toBe(1);
  // The phone can take the lock away (a low battery, say): it's taken again.
  await guest.evaluate(() => (window as any).__wake.last.release());
  await expect.poll(() => held(guest)).toBe(1);
  await page.getByRole('button', { name: 'Pause for everyone', exact: true }).click();
  for (const p of [page, guest]) await expect.poll(() => held(p)).toBe(0);
  await context.close();
});

test('a video paused by the phone in the background starts again at once', async ({ page }) => {
  await enter(page, 'Asha');
  await addVideo(page, 'Movie night');
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  const video = page.locator('.player-screen video');
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => !el.paused)).toBe(true);
  // What a phone does when the page goes to the background: hides it, and pauses its video.
  const resumed = await video.evaluate(async (el: HTMLVideoElement) => {
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    el.pause();
    // Well inside the sync loop's 300 ms, which a phone may never get round to.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return !el.paused;
  });
  expect(resumed).toBe(true);
  // Still playing for the room, and nobody is asked to tap.
  await expect(page.getByRole('button', { name: 'Pause for everyone', exact: true })).toBeVisible();
  await expect(page.locator('.autoplay-prompt')).toHaveCount(0);
});

async function fakeShare(client: Page) {
  await client.addInitScript(() => {
    // A moving test surface substitutes for the native OS picker. WebRTC is real.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d')!;
      const timer = setInterval(() => {
        ctx.fillStyle = '#15a578';
        ctx.fillRect(0, 0, 640, 360);
        ctx.clearRect(0, 0, Date.now() % 100, 10);
        const room = Reflect.get(window, 'roomImage');
        if (room) ctx.drawImage(room, 0, 0, 640, 360);
      }, 80);
      const stream = canvas.captureStream(12);
      const context = new AudioContext();
      const tone = context.createOscillator();
      const output = context.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      stream.addTrack(output.stream.getAudioTracks()[0]);
      const track = stream.getVideoTracks()[0];
      Reflect.set(window, 'shareTrack', track);
      track.addEventListener('ended', () => clearInterval(timer));
      return stream;
    };
  });
}

async function expectSharedPixels(client: Page) {
  const stage = client.locator('.watch-stage .shared-screen');
  await expect(stage.locator('.screen-wait')).toHaveCount(0);
  // Check the composited player, including whether a layer is covering the video.
  await expect.poll(async () => {
    const png = await stage.screenshot();
    return client.evaluate(async (src) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + src;
      await img.decode();
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(img, img.width / 2, img.height / 2, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return g > 120 && g > r + 60 && b > 70;
    }, png.toString('base64'));
  }).toBe(true);
}

test('screen share needs host approval, streams inside the player and releases capture', async ({ page, browser }) => {
  await enter(page, 'Host');
  const guest = await browser.newPage();
  const mobile = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  await fakeShare(mobile);
  await fakeShare(guest);
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
  try {
    await enter(guest, 'Guest', page.url());
    await enter(mobile, 'Phone', page.url());
    for (const viewer of [guest, mobile]) await expect(viewer.locator('.screen-trigger')).toHaveCount(0);
    await button(page, 'Room settings').click();
    const setting = page.getByRole('switch', { name: 'Screen sharing requests' });
    await expect(setting).toHaveAttribute('aria-checked', 'false');
    await setting.click();
    await mobile.locator('.screen-trigger').tap();
    await expect(mobile.getByText(/available on desktop only/)).toBeVisible();
    await expect(page.locator('.notice-screen')).toHaveCount(0);
    await setting.click();
    for (const viewer of [guest, mobile]) await expect(viewer.locator('.screen-trigger')).toHaveCount(0);
    await setting.click();
    await page.keyboard.press('Escape');
    await button(guest, 'Request screen sharing').click();
    await expect(page.locator('.notice-stack .notice-screen')).toContainText('Guest');
    await button(page, 'Decline').click();
    await expect(guest.locator('.share-prompt')).toContainText('declined');
    await button(guest, 'Request screen sharing').click();
    await button(page, 'Allow').click();
    await expect(guest.locator('.share-prompt')).toContainText('approved');
    expect(await guest.evaluate(() => Reflect.has(window, 'shareTrack'))).toBe(false);
    await button(guest, 'Choose screen').click();
    const video = page.locator('.watch-stage .shared-screen video');
    await expect(video).toBeVisible();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(640);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    await expectSharedPixels(guest);
    for (const client of [page, mobile]) {
      await expectSharedPixels(client);
      const sound = client.locator('.shared-screen audio');
      await expect(sound).toHaveJSProperty('muted', false);
      await expect(sound).toHaveJSProperty('paused', false);
      await expect.poll(() => sound.evaluate(async (el: HTMLAudioElement) => {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        const output = (el as HTMLAudioElement & { captureStream(): MediaStream }).captureStream();
        ctx.createMediaStreamSource(output).connect(analyser);
        await new Promise(resolve => setTimeout(resolve, 160));
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        await ctx.close();
        return Math.max(...samples);
      })).toBeGreaterThan(0.01);
    }
    await expect(guest.locator('.shared-screen audio')).toHaveCount(0);
    await button(mobile, 'Fullscreen shared screen').tap();
    await button(mobile, 'Rotate shared screen').tap();
    await expect(mobile.locator('video.share-rotated')).toBeVisible();
    await button(mobile, 'Exit fullscreen').tap();
    await expect(mobile.locator('.share-rotated')).toHaveCount(0);
    await button(page, 'Fullscreen shared screen').click();
    await expect(page.locator('.shared-screen:fullscreen')).toBeVisible();
    await expect(video).toHaveJSProperty('controls', false);
    await button(page, 'Exit fullscreen').click();
    await expect(page.locator(':fullscreen')).toHaveCount(0);
    await button(page, 'Stop screen sharing').click();
    await expect(guest.locator('.shared-screen')).toHaveCount(0);
    await expect.poll(() => guest.evaluate(() => Reflect.get(window, 'shareTrack').readyState)).toBe('ended');
    await expect(button(guest, 'Request screen sharing')).toBeVisible();
  } finally {
    await mobile.close();
    await guest.close();
  }
});

test('host screen share supports late mobile viewers, native stop and paused return', async ({ page, browser }) => {
  await fakeShare(page);
  await enter(page, 'Host');
  await addVideo(page, 'Movie');
  const movie = page.locator('.player-screen video');
  await expect.poll(() => movie.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(4);
  await page.locator('.seek-bar').fill('2');
  await page.getByRole('button', { name: 'Play for everyone', exact: true }).last().click();
  await expect.poll(() => movie.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(2);
  await page.getByRole('button', { name: 'Share screen', exact: true }).click();
  await expectSharedPixels(page);
  const roomImage = await page.screenshot();
  await page.evaluate(async (png) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    Reflect.set(window, 'roomImage', image);
  }, roomImage.toString('base64'));
  await expect(page.locator('.screen-presenter')).toBeVisible();
  await page.evaluate(() => Reflect.deleteProperty(window, 'roomImage'));
  await page.locator('.screen-tools button').hover();
  await page.waitForTimeout(1650);
  await expect(page.locator('.screen-presenter')).toBeVisible();
  for (const label of ['Room settings', 'Invite friends']) {
    await page.getByRole('button', { name: label, exact: true }).first().click();
    await expect(page.locator('.modal-backdrop')).toBeVisible();
    await page.waitForTimeout(1650);
    await expect(page.locator('.screen-presenter')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-backdrop')).toHaveCount(0);
    await expect(page.locator('.screen-presenter')).toBeVisible();
  }
  await expectSharedPixels(page);
  const phone = await browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true });
  try {
    await phone.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      let block = true;
      HTMLMediaElement.prototype.play = function () {
        if (block && this instanceof HTMLAudioElement && this.closest('.shared-screen'))
          return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'));
        if (block && this instanceof HTMLVideoElement && this.closest('.shared-screen')) {
          block = false;
          this.autoplay = false;
          this.pause();
          return Promise.reject(new DOMException('Gesture required', 'NotAllowedError'));
        }
        return play.call(this);
      };
    });
    await enter(phone, 'Phone', page.url());
    await expect(phone.locator('.room-account-button')).toBeInViewport({ ratio: 1 });
    await phone.getByRole('button', { name: 'Play shared screen' }).tap();
    await expect(phone.locator('.shared-screen audio')).toHaveJSProperty('paused', false);
    const video = phone.locator('.shared-screen video');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(640);
    await expectSharedPixels(phone);
    const tools = phone.locator('.screen-tools');
    await expect(tools).toHaveCSS('opacity', '1');
    await expect(tools).toHaveCSS('opacity', '0', { timeout: 13000 });
    await video.tap();
    await expect(tools).toHaveCSS('opacity', '1');
    await page.evaluate(() => {
      const track = Reflect.get(window, 'shareTrack');
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    for (const client of [page, phone]) {
      const restored = client.locator('.player-screen video');
      await expect.poll(() => restored.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1.9);
      expect(await restored.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    }
  } finally {
    await phone.close();
  }
});
