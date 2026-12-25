import { expect, test } from '@playwright/test';
import { ensureAuthSchema, getAuthDb, closeAuthDb } from '../../backend/src/auth/db.js';
import { createSession } from '../../backend/src/auth/services/sessions.js';
import { randomUUID } from 'node:crypto';

test('World private watch invitation across desktop and phone', async ({ browser, baseURL }) => {
  test.skip(
    !process.env.TURSO_DATABASE_URL?.startsWith('file:') || process.env.WORLD_TEST_DB !== '1',
    'Requires isolated local test database',
  );
  test.setTimeout(90000);
  await ensureAuthSchema();
  async function viewer(name: string, width: number) {
    const id = randomUUID();
    await getAuthDb().execute({
      sql: 'INSERT INTO auth_users(id,email,display_name,email_verified_at,created_at,updated_at) VALUES(?,?,?,1,1,1)',
      args: [id, id + '@example.test', name],
    });
    const { token } = await createSession({ userId: id });
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.context().addCookies([{ name: 'inflix_session', value: token, url: baseURL! }]);
    await page.goto('/');
    await page.getByRole('main').getByRole('button', { name: 'Create a room', exact: true }).click();
    await page.getByLabel('Your name').fill(name);
    await page.getByRole('button', { name: 'Create my room' }).click();
    const button = (name: string) =>
      page.locator('.world-panel').getByRole('button', { name, exact: true });
    return { page, button };
  }
  const a = await viewer('Alex', 1440);
  const b = await viewer('Sam', 390);
  // Finish both test DB inserts before the server starts recording World presence.
  await a.page.locator('.world-button').click();
  await b.page.locator('.world-button').click();
  if (process.env.WORLD_LIVE_POSTERS) {
    await b.button('My Posts').click();
    await b.button('Create post').click();
    await b.page.getByLabel('Movie or series').fill('Breaking Bad');
    await expect(b.page.locator('.ws-matches [aria-pressed=true]')).toContainText('Series');
    await expect
      .poll(() =>
        b.page
          .locator('.ws-matches [aria-pressed=true] img')
          .evaluate((e: HTMLImageElement) => e.naturalWidth),
      )
      .toBeGreaterThan(0);
    await b.page.screenshot({ path: test.info().outputPath('series.png') });
  }
  await b.button('Discovery').click();
  await expect(b.page.getByText('No invitations here yet')).toBeVisible();
  await a.button('My Posts').click();
  await a.button('Create post').click();
  await a.page.getByLabel('Movie or series').fill('Interstellar');
  if (process.env.WORLD_LIVE_POSTERS) {
    await expect(a.page.locator('.ws-matches [aria-pressed=true]')).toContainText('Movie');
    await a.page.screenshot({ path: test.info().outputPath('movie.png') });
  }
  await a.page.getByLabel('Genre', { exact: true }).fill('Sci-Fi');
  await a.page.getByLabel('Language', { exact: true }).fill('English');
  await a.page.getByLabel('Invitation ·').fill('Anyone up for a movie tonight?');
  await a.button('Publish').click();
  await expect(a.page.locator('.ws-card')).toBeVisible();
  await expect(b.button("I'm Interested").first()).toBeVisible({ timeout: 2000 });
  if (process.env.WORLD_LIVE_POSTERS)
    await expect
      .poll(() => b.page.locator('img.ws-poster').evaluate((e: HTMLImageElement) => e.naturalWidth))
      .toBeGreaterThan(0);
  await a.button('Requests').click();
  await expect(a.page.getByText('No incoming requests')).toBeVisible();
  const search = b.page.getByRole('searchbox', { name: 'Search movies and series' });
  await search.fill('Fight Club');
  await expect(b.page.getByText('No matching titles')).toBeVisible();
  await search.fill('STELLAR');
  await expect(b.page.locator('.ws-discovery')).toBeVisible();
  await b.page.screenshot({ path: test.info().outputPath('phone.png') });
  await b.button("I'm Interested").first().click();
  await expect(b.button('Requested')).toBeVisible();
  await expect(a.button('Accept')).toBeVisible({ timeout: 2000 });
  await b.button('Connections').click();
  await expect(b.page.getByText('No connections yet')).toBeVisible();
  await a.button('Accept').click();
  await expect(a.page.getByText('Approved', { exact: true })).toBeVisible();
  await expect(b.button('Open chat with Alex')).toBeVisible({ timeout: 2000 });
  await a.button('Connections').click();
  await expect(a.button('Open chat with Sam')).toBeVisible();
  await b.button('Open chat with Alex').click();
  await b.page.getByLabel('Private message').fill('Ready!');
  await b.button('Choose emoji').click();
  await b.button('🍿').click();
  await expect(b.page.getByLabel('Private message')).toHaveValue('Ready!🍿');
  await b.button('Send message').click();
  await expect(a.button('Open chat with Sam, unread')).toBeVisible();
  await a.page.locator('.ws-conversation').hover();
  await expect(a.page.locator('.ws-conversation')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(a.page.locator('.ws-chat-link')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await a.page.screenshot({ path: test.info().outputPath('hover.png') });
  await a.page.getByText('Sam', { exact: true }).click();
  await expect(a.page.locator('.ws-log').getByText('Ready!')).toBeVisible({ timeout: 2000 });
  await expect(a.page.locator('.ws-list time')).toBeHidden();
  await expect(a.page.locator('.ws-list')).toContainText('Ready!🍿');
  await expect(b.page.locator('.ws-list')).toBeHidden();
  await a.page.getByLabel('Private message').fill('Great, see you at 9!');
  await a.button('Send message').click();
  await expect(b.page.locator('.ws-log')).toContainText('Great, see you at 9!');
  await expect(a.page.locator('.ws-list')).toContainText('You · Great, see you at 9!');
  await a.page.screenshot({ path: test.info().outputPath('split.png'), animations: 'disabled' });
  await b.page.screenshot({ path: test.info().outputPath('chat.png'), animations: 'disabled' });
  await expect(b.button('Back to conversations')).toHaveCount(0);
  await b.page.locator('.ws-thread .ws-person').click();
  await b.button('Close profile').click();
  const log = b.page.locator('.ws-log');
  await log.dispatchEvent('touchstart', { touches: [{ identifier: 0, clientX: 40, clientY: 300 }] });
  await log.dispatchEvent('touchmove', { touches: [{ identifier: 0, clientX: 160, clientY: 304 }] });
  await expect(b.page.locator('.ws-inbox')).toHaveAttribute('data-dragging', 'true');
  await log.dispatchEvent('touchend', {
    changedTouches: [{ identifier: 0, clientX: 240, clientY: 310 }],
  });
  await expect(b.page.locator('.ws-list')).toBeVisible();
  await expect(b.page.locator('.ws-list')).toContainText('Great, see you at 9!');
  await b.button('Open chat with Alex').click();
  await a.page.locator('.ws-thread .ws-person').click();
  await expect(a.page.locator('.ws-list')).toBeHidden();
  await expect(a.page.locator('.ws-partner .ws-profile')).toBeVisible();
  await a.button('Start watching together').click();
  await a.button('Share invite').click();
  await expect(b.page.locator('.ws-log a')).toHaveAttribute('href', new URL(a.page.url()).pathname, {
    timeout: 2000,
  });
  await a.page.screenshot({ path: test.info().outputPath('desktop.png') });
  await a.button('Connections').click();
  await expect(a.button('Remove')).toHaveCount(0);
  await expect(a.button('Open chat with Sam')).toBeVisible();
  await a.button('View profile of Sam').click();
  await a.button('Remove').click();
  await a.button('Remove connection').click();
  await expect(b.page.getByText('No connections yet')).toBeVisible({ timeout: 2000 });
  await b.button('My Profile').click();
  await b.button('Edit profile').click();
  await b.page.getByLabel('Country').selectOption('IN');
  await b.page.getByLabel('About me').fill('Weekend cinema');
  await b.button('Save changes').click();
  await expect(b.page.getByText('Weekend cinema')).toBeVisible();
  await expect(b.page.getByText(/India/)).toBeVisible();
  closeAuthDb();
});
