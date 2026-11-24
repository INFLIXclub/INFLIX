import { getAuthDb } from '../db.js';
import { hashAuthToken } from './security.js';

export async function consumeRateLimit({
  scope,
  identifier,
  limit,
  windowSeconds,
}) {
  if (
    typeof scope !== 'string' ||
    !scope ||
    typeof identifier !== 'string' ||
    !identifier ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(windowSeconds) ||
    windowSeconds < 1
  ) {
    throw new Error('Invalid rate-limit configuration.');
  }

  const now = Math.floor(Date.now() / 1000);
  const keyHash = hashAuthToken(`${scope}:${identifier}`);

  const result = await getAuthDb().execute({
    sql: `
      INSERT INTO auth_rate_limits (
        key_hash, attempts, window_started_at, expires_at, updated_at
      )
      VALUES (?, 1, ?, ?, ?)
      ON CONFLICT(key_hash) DO UPDATE SET
        attempts = CASE
          WHEN auth_rate_limits.window_started_at <= ? THEN 1
          ELSE auth_rate_limits.attempts + 1
        END,
        window_started_at = CASE
          WHEN auth_rate_limits.window_started_at <= ? THEN ?
          ELSE auth_rate_limits.window_started_at
        END,
        expires_at = CASE
          WHEN auth_rate_limits.window_started_at <= ? THEN ?
          ELSE auth_rate_limits.expires_at
        END,
        updated_at = ?
      RETURNING attempts, window_started_at
    `,
    args: [
      keyHash,
      now,
      now + windowSeconds,
      now,
      now - windowSeconds,
      now - windowSeconds,
      now,
      now - windowSeconds,
      now + windowSeconds,
      now,
    ],
  });

  const row = result.rows[0];

  if (!row) {
    throw new Error('Unable to update authentication rate limit.');
  }

  const attempts = Number(row.attempts);
  const windowStartedAt = Number(row.window_started_at);

  return {
    allowed: attempts <= limit,
    attempts,
    limit,
    retryAfterSeconds: Math.max(
      0,
      windowStartedAt + windowSeconds - now,
    ),
  };
}
