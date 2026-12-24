import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Redis from 'ioredis-mock';

import { withRedisAiLock } from '../backend/src/ai/redisLock.js';
import { traceTurn } from '../backend/src/ai/telemetry.js';

test('cancelled lock waiter never enters the protected callback', async t => {
  t.mock.method(console, 'info', () => {});

  const redis = new Redis({ port: 6395 });
  const key = 'test:cancelled-waiter';

  await redis.set(key, 'existing-owner', 'PX', 30000);

  const req = new EventEmitter();
  const res = new EventEmitter();
  res.setHeader = () => {};

  let entered = false;

  const pending = traceTurn(req, res, () =>
    withRedisAiLock(redis, key, async () => {
      entered = true;
    }),
  );

  const rejected = assert.rejects(pending, {
    status: 499,
    code: 'request_cancelled',
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  res.emit('close');

  await rejected;

  assert.equal(entered, false);
  assert.equal(await redis.get(key), 'existing-owner');

  await redis.del(key);
});

test('callback failure releases its owned lock', async () => {
  const redis = new Redis({ port: 6396 });
  const key = 'test:failed-callback';

  await assert.rejects(
    withRedisAiLock(redis, key, async () => {
      throw new Error('Callback failed');
    }),
    /Callback failed/,
  );

  assert.equal(await redis.get(key), null);

  const result = await withRedisAiLock(
    redis, key, async () => 'recovered',
  );

  assert.equal(result, 'recovered');
});

test('lock release cannot delete a replacement owner', async () => {
  const redis = new Redis({ port: 6397 });
  const key = 'test:replacement-owner';

  await withRedisAiLock(redis, key, async () => {
    await redis.set(key, 'replacement-owner', 'PX', 30000);
  });

  assert.equal(await redis.get(key), 'replacement-owner');

  await redis.del(key);
});
