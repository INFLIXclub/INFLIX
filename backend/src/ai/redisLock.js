import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { providerContext, throwIfCancelled } from './telemetry.js';

const PREFIX = 'inflix:ai:v1:lock';
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

/**
 * A token-owned Redis lease. The lease is renewed while the callback is running,
 * and release/renew operations can never affect a lock owned by another worker.
 */
export async function withRedisAiLock(
  redis,
  key,
  callback,
  { leaseMs = 300_000, renewEveryMs = 60_000, waitAttempts = 300, waitMs = 100 } = {},
) {
  const { signal, deadline: requestDeadline } = providerContext();
  throwIfCancelled();

  const token = randomUUID();
  let acquired = false;

  const deadline = Math.min(
    Date.now() + waitAttempts * waitMs,
    requestDeadline ?? Infinity,
  );
  for (let attempt = 0; attempt < waitAttempts; attempt += 1) {
    throwIfCancelled();
    if (Date.now() >= deadline) break;

    if (await redis.set(key, token, 'PX', leaseMs, 'NX') === 'OK') {
      acquired = true;
      break;
    }
    // Desynchronize competing participants while preserving the original wait budget.
    const remaining = deadline - Date.now();
    if (remaining <= 0 || attempt + 1 === waitAttempts) break;
    const delay = Math.min(1000, waitMs * 2 ** Math.min(attempt, 4));
    try {
      await sleep(
        Math.min(remaining, delay * (0.7 + Math.random() * 0.3)),
        undefined,
        { signal },
      );
    } catch (error) {
      throwIfCancelled();
      throw error;
    }
  }

  if (!acquired) {
    throwIfCancelled();
    const error = new Error('The AI conversation is busy. Please try again.');
    error.status = 409;
    throw error;
  }

  let leaseLost = false;
  let renewal = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => {
      if (leaseLost) return;
      const result = await redis.eval(RENEW, 1, key, token, String(leaseMs));
      if (Number(result) !== 1) leaseLost = true;
    }).catch(() => {
      leaseLost = true;
    });
  }, renewEveryMs);
  timer.unref?.();

  try {
    throwIfCancelled();
    const result = await callback();
    await renewal;
    if (leaseLost) {
      const error = new Error('The AI conversation lock was lost. Please retry your request.');
      error.status = 409;
      throw error;
    }
    return result;
  } finally {
    clearInterval(timer);
    await renewal;
    await redis.eval(RELEASE, 1, key, token);
  }
}

export async function withRedisAiRoomLock(redis, roomCode, callback, options = {}) {
  const key = `${PREFIX}:room:${roomCode}`;
  return withRedisAiLock(redis, key, callback, options);
}
