import { del, list } from '@vercel/blob';
import { sweepOldUploads } from '../backend/src/uploads.js';
import { getServerlessAiContext } from '../backend/src/ai/serverless.js';

const ROOM_CODE_PATTERN = /^[A-Z2-9]{6}$/;

async function sweepStore({ redis, token }) {
  let cursor;
  let removed = 0;
  let scanned = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await list({
      prefix: 'ai/',
      limit: 1000,
      ...(cursor ? { cursor } : {}),
      token,
    });
    const expiredPaths = [];
    const activeRoomCache = new Map();

    for (const blob of page.blobs || []) {
      scanned += 1;
      const parts = blob.pathname.split('/');
      const roomCode = parts[2];
      if (!ROOM_CODE_PATTERN.test(roomCode || '')) continue;
      if (!activeRoomCache.has(roomCode)) {
        activeRoomCache.set(roomCode, Boolean(await redis.exists(`inflix:room:${roomCode}`)));
      }
      if (activeRoomCache.get(roomCode)) continue;
      expiredPaths.push(blob.pathname);
    }

    if (expiredPaths.length) {
      await del(expiredPaths, { token });
      removed += expiredPaths.length;
    }

    cursor = page.cursor;
    hasMore = Boolean(page.hasMore && cursor);
  }

  return { scanned, removed };
}

async function cleanupAi() {
  const { redis } = await getServerlessAiContext();
  const tokens = [...new Set([
    process.env.AI_BLOB_READ_WRITE_TOKEN,
    process.env.BLOB_READ_WRITE_TOKEN,
  ].filter(Boolean))];

  if (!tokens.length) {
    throw new Error('AI image storage is not configured.');
  }

  const totals = { scanned: 0, removed: 0 };
  for (const token of tokens) {
    const result = await sweepStore({ redis, token });
    totals.scanned += result.scanned;
    totals.removed += result.removed;
  }
  return totals;
}

export default async function handler(request, response) {
  if (!process.env.CRON_SECRET) {
    return response.status(503).json({
      error: 'Cleanup authentication is not configured.',
    });
  }

  if (request.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return response.status(401).json({ error: 'Unauthorized.' });
  }

  const [ai, uploads] = await Promise.allSettled([
    cleanupAi(),
    Promise.resolve().then(() => sweepOldUploads()),
  ]);

  if (ai.status === 'rejected') {
    console.error('AI image cleanup failed:', ai.reason);
  }

  if (uploads.status === 'rejected') {
    console.error('Upload sweep failed:', uploads.reason);
  }

  const ok = ai.status === 'fulfilled' &&
    uploads.status === 'fulfilled';

  return response.status(ok ? 200 : 500).json({
    ok,
    ai: ai.status === 'fulfilled'
      ? ai.value
      : { error: 'AI image cleanup failed.' },
    uploads: uploads.status === 'fulfilled'
      ? { removed: uploads.value }
      : { error: 'Upload sweep failed.' },
  });
}
