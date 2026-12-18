import test from 'node:test';
import assert from 'node:assert/strict';
import { queuePoster } from '../backend/src/queuePoster.js';

for (const [url, endpoint, metadata, image] of [
  ['https://xvideos.com/video.abc123/test', 'https://www.xvideos.com/embedframe/abc123',
    "setThumbUrl169('https://thumb.xvideos-cdn.com/frame.jpg')", 'https://thumb.xvideos-cdn.com/frame.jpg'],
  ['https://www.redtube.net/123', 'https://embed.redtube.net/?id=123',
    '{"image_url":"https://pix.rdtcdn.com/poster.jpg"}', 'https://pix.rdtcdn.com/poster.jpg'],
  ['https://www.sunporno.com/v/123/example/', 'https://www.sunporno.com/embed/123?skin=skin-done',
    '<meta property="og:image" content="https://acdn.sunporno.com/p.jpg">', 'https://acdn.sunporno.com/p.jpg'],
]) {
  test(`poster resolves through the designated player for ${new URL(url).hostname}`, async () => {
    const room = { playlist: [{ id: 'one', adult: true, url }] };
    const result = await queuePoster(room, 'one', async (target, options) => {
      assert.equal(target, endpoint);
      assert.equal(options.redirect, 'error');
      return new Response(metadata);
    });
    assert.equal(result.poster, image);
  });
}

test('unknown items and untrusted thumbnail origins keep the placeholder', async () => {
  const room = { playlist: [{ id: 'one', adult: true, url: 'https://redtube.com/456' }] };
  let calls = 0;
  const fetchPage = async () => {
    calls++;
    return new Response('{"image_url":"https://pix.rdtcdn.com.example.org/image.jpg"}');
  };
  assert.equal((await queuePoster(room, 'missing', fetchPage)).poster, null);
  assert.equal(calls, 0);
  assert.equal((await queuePoster(room, 'one', fetchPage)).poster, null);
  assert.equal(calls, 1);
});
