import { randomUUID } from 'node:crypto';

const PREFIX = 'inflix:ai:v1:lock';
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export async function withRedisAiRoomLock(redis, roomCode, callback) {
  const key = `${PREFIX}:room:${roomCode}`;
  const token = randomUUID();
  let acquired = false;

  for (let attempt = 0; attempt < 300; attempt++) {
    if (await redis.set(key, token, 'PX', 180_000, 'NX') === 'OK') {
      acquired = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (!acquired) throw new Error('The shared AI conversation is busy. Please try again.');

  try {
    return await callback();
  } finally {
    await redis.eval(RELEASE, 1, key, token);
  }
}