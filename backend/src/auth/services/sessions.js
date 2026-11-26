import { ensureAuthSchema, getAuthDb } from '../db.js';
import {
  generateId,
  generateSessionToken,
  hashAuthToken,
} from './security.js';

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const LAST_SEEN_UPDATE_SECONDS = 60 * 60;

export async function createSession({ userId, userAgent = null }) {
  await ensureAuthSchema();

  if (typeof userId !== 'string' || !userId) {
    throw new Error('A valid user ID is required.');
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const token = generateSessionToken();
  const tokenHash = hashAuthToken(token);
  const sessionId = generateId();

  const result = await db.execute({
    sql: `
      INSERT INTO auth_sessions (
        id, user_id, token_hash, expires_at,
        created_at, last_seen_at, user_agent
      )
      SELECT ?, id, ?, ?, ?, ?, ?
      FROM auth_users
      WHERE id = ?
        AND email_verified_at IS NOT NULL
        AND deleted_at IS NULL
    `,
    args: [
      sessionId,
      tokenHash,
      now + SESSION_TTL_SECONDS,
      now,
      now,
      typeof userAgent === 'string' ? userAgent.slice(0, 512) : null,
      userId,
    ],
  });

  if (Number(result.rowsAffected) !== 1) {
    throw new Error('Unable to create a session for this account.');
  }

  return {
    sessionId,
    token,
    expiresAt: now + SESSION_TTL_SECONDS,
  };
}

export async function getSession(token) {
  await ensureAuthSchema();

  if (
    typeof token !== 'string' ||
    !/^[A-Za-z0-9_-]{40,60}$/.test(token)
  ) {
    return null;
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const tokenHash = hashAuthToken(token);

  const result = await db.execute({
    sql: `
      SELECT
        s.id AS session_id,
        s.user_id,
        s.expires_at,
        s.last_seen_at,
        u.email,
        u.display_name,
        u.avatar_url
      FROM auth_sessions s
      JOIN auth_users u ON u.id = s.user_id
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
        AND u.email_verified_at IS NOT NULL
        AND u.deleted_at IS NULL
      LIMIT 1
    `,
    args: [tokenHash, now],
  });

  const row = result.rows[0];

  if (!row) return null;

  const lastSeenAt = Number(row.last_seen_at || 0);

  if (now - lastSeenAt >= LAST_SEEN_UPDATE_SECONDS) {
    await db.execute({
      sql: `
        UPDATE auth_sessions
        SET last_seen_at = ?
        WHERE id = ?
          AND revoked_at IS NULL
          AND expires_at > ?
      `,
      args: [now, row.session_id, now],
    });
  }

  return {
    sessionId: String(row.session_id),
    user: {
      id: String(row.user_id),
      email: String(row.email),
      displayName: String(row.display_name),
      avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    },
    expiresAt: Number(row.expires_at),
  };
}

export async function revokeSession(token) {
  await ensureAuthSchema();

  if (
    typeof token !== 'string' ||
    !/^[A-Za-z0-9_-]{40,60}$/.test(token)
  ) {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);

  const result = await getAuthDb().execute({
    sql: `
      UPDATE auth_sessions
      SET revoked_at = ?
      WHERE token_hash = ?
        AND revoked_at IS NULL
    `,
    args: [now, hashAuthToken(token)],
  });

  return Number(result.rowsAffected) === 1;
}

export async function revokeAllUserSessions(userId) {
  await ensureAuthSchema();

  if (typeof userId !== 'string' || !userId) {
    throw new Error('A valid user ID is required.');
  }

  const now = Math.floor(Date.now() / 1000);

  const result = await getAuthDb().execute({
    sql: `
      UPDATE auth_sessions
      SET revoked_at = ?
      WHERE user_id = ?
        AND revoked_at IS NULL
    `,
    args: [now, userId],
  });

  return Number(result.rowsAffected);
}
