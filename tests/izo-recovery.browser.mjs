// Run with node tests/izo-recovery.browser.mjs. No production requests or room server.
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client';
      import Izo from './frontend/src/InflixAI';
      createRoot(document.getElementById('root')).render(
        <Izo open roomCode="ABC234" identity={{id:'me',name:'Test',token:'local'}} onClose={()=>{}} />
      );
    `,
    loader: 'tsx', resolveDir: process.cwd(),
  },
  jsx: 'automatic', bundle: true, write: false, outdir: 'virtual',
  define: { 'import.meta.env.VITE_SOCKET_PATH': '"/socket.io"' },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('https://izo.invalid');
  await page.clock.install();
  await page.evaluate(() => {
    const sessions = { private: [], shared: [] };
    window.attempts = [];
    window.polls = 0;
    window.fetch = async (url, { body, signal }) => {
      const mode = body?.get('mode') || new URL(url, location.href).searchParams.get('mode');
      const messages = sessions[mode];
      if (!body) window.polls++;
      if (body) {
        const requestId = body.get('requestId');
        if (window.legacy) {
          const content = body.get('question');
          const answer = 'Answered ' + content;
          for (const [role, text] of [['user', content], ['assistant', answer]]) {
            messages.push({ id: crypto.randomUUID(), role, content: text, authorParticipantId: 'me',
              sequence: messages.length + 1, attachmentIds: role === 'user' && body.get('image') ? ['image'] : [] });
          }
          if (body.get('image')) messages.at(-1).analysis = {
            title:'Image analysis', answer, description:'A suited figure', confidence:'uncertain',
            objects:['suit','tie'], visibleText:[], identities:[], facts:[], limitations:[], sources:[],
          };
          return Response.json({ answer, session: { id: 'legacy', roomCode: 'ABC234', mode, messages, version: messages.length } });
        }
        window.attempts.push(requestId);
        if (window.attempts.length === 1) return Response.json({ error: 'Quota reached' }, { status: 429, headers: { 'Retry-After': '4' } });
        if (window.attempts.length === 3) {
          return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        }
        if (window.attempts.length === 6) {
          const echo = { id: requestId, requestId, role: 'user', authorParticipantId: 'me', content: body.get('question') };
          const partial = Response.json({ session: { mode, messages: [...messages, echo], version: messages.length + 1 } });
          messages.push(echo, { id: crypto.randomUUID(), role: 'assistant', requestId, content: 'Late saved reply' });
          return partial;
        }
        messages.push({ id: requestId, requestId, role: 'user', authorParticipantId: 'me', content: body.get('question') },
          { id: crypto.randomUUID(), role: 'assistant', content: mode + ' delivered' });
      }
      if (body && window.attempts.length === 5) {
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }
      return Response.json({ session: { messages, mode, version: messages.length } });
    };
  });
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  const send = page.getByLabel('Send message');
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect.poll(() => page.evaluate(() => window.polls)).toBe(1);
  await page.clock.fastForward(30000);
  expect(await page.evaluate(() => window.polls)).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(70000);
  expect(await page.evaluate(() => window.polls)).toBe(1);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => page.evaluate(() => window.polls)).toBe(2);
  await page.getByLabel('Ask IZO').fill('Same question');
  await send.click();
  await expect(page.getByRole('button', { name: 'Waiting for capacity' })).toBeDisabled();
  await page.clock.fastForward(6000);
  await expect(page.getByText('Quota reached', { exact: false })).toBeVisible();
  await retry.click();
  await expect(page.getByText('private delivered')).toBeVisible();
  await page.getByLabel('Switch to Room AI').click();
  await expect(page.getByText('private delivered')).toHaveCount(0);
  await page.getByLabel('Ask IZO').fill('Same question');
  await send.click();
  await expect(page.getByText('IZO is thinking...')).toBeVisible();
  await page.clock.fastForward(61000);
  await expect(retry).toBeEnabled();
  await page.clock.fastForward(3000);
  await retry.click();
  await expect(page.getByText('shared delivered')).toBeVisible();
  const ids = await page.evaluate(() => window.attempts);
  expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]]);
  expect(ids[0]).not.toBe(ids[2]);
  await page.getByLabel('Ask IZO').fill('Same question');
  await send.click();
  await expect(page.getByText('IZO is thinking...')).toBeVisible();
  await page.clock.fastForward(3000);
  await expect(page.getByText('shared delivered')).toHaveCount(2);
  await expect(page.getByText('IZO is thinking...')).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await page.getByLabel('Ask IZO').fill('Incomplete turn');
  await send.click();
  await expect(page.getByText(/could not verify a saved reply/)).toBeVisible();
  await expect(retry).toBeEnabled();
  await expect(page.getByText('IZO is thinking...')).toHaveCount(0);
  await expect(page.getByText('Incomplete turn', {exact:true})).toHaveCount(1);
  await page.clock.fastForward(3500);
  await expect(page.getByText('Late saved reply')).toBeVisible();
  await expect(retry).toHaveCount(0);
  await page.getByLabel('Switch to Private AI').click();
  await page.evaluate(() => { window.legacy = true; });
  for (const text of ['HI', 'yo wassup', 'WTF', 'HI']) {
    await page.getByLabel('Ask IZO').fill(text);
    await send.click();
    await expect(page.getByText('Answered ' + text, { exact:true }).last()).toBeVisible();
    await expect(retry).toHaveCount(0);
  }
  await expect(page.getByText('HI', {exact:true})).toHaveCount(2);
  await expect(page.getByText('Answered HI', {exact:true})).toHaveCount(2);
  await page.getByLabel('Switch to Room AI').click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'frame.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
  });
  await page.getByLabel('Ask IZO').fill('Who is this character?');
  await send.click();
  await expect(page.getByText('Answered Who is this character?')).toBeVisible();
  await expect(page.getByText('Who is this character?', {exact:true})).toHaveCount(1);
  await expect(page.getByAltText('Image you sent')).toHaveCount(1);
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole('button', {name:/Look closer/})).toBeVisible();
  await expect(page.getByRole('link', {name:/Search the web/})).toHaveAttribute('href', /suit%20tie/);
  await expect(page.locator('.inflix-ai-user-message.is-single-line').last()).toHaveCSS('border-radius', '999px');
  await page.getByRole('button', {name:/Try a match/}).click();
  await expect(page.getByText(/^Answered Give your best tentative/)).toBeVisible();
  console.log('IZO browser recovery passed');
} finally {
  await browser.close();
}
