import { OAuth2Client } from 'google-auth-library';
import { getAuthDb, ensureAuthSchema } from '../db.js';
import { createSession, getSession } from './sessions.js';
import { generateId } from './security.js';

const client = new OAuth2Client();

function authError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isRetryableTransactionError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');

  return (
    /SQLITE_BUSY|SQLITE_LOCKED|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY/.test(code) ||
    /database is locked|unique constraint failed/i.test(message)
  );
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export async function loginWithGoogle({ credential, userAgent = null }) {
  const clientId = process.env.GOOGLE_CLIENT_ID;

  if (!clientId) {
    throw authError(
      'GOOGLE_AUTH_NOT_CONFIGURED',
      'Google sign-in is not configured.',
    );
  }

  if (typeof credential !== 'string' || !credential || credential.length > 10000) {
    throw authError('GOOGLE_TOKEN_INVALID', 'Invalid Google credential.');
  }

  let payload;

  try {
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: clientId,
    });

    payload = ticket.getPayload();
  } catch {
    throw authError('GOOGLE_TOKEN_INVALID', 'Google sign-in could not be verified.');
  }

  const email = normalizeEmail(payload?.email);
  const googleSub = payload?.sub;
  const emailVerified = payload?.email_verified === true;

  if (!googleSub || !email || !emailVerified) {
    throw authError(
      'GOOGLE_EMAIL_UNVERIFIED',
      'A verified Google email address is required.',
    );
  }

  await ensureAuthSchema();

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const displayName =
    typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim().slice(0, 40)
      : email.split('@')[0].slice(0, 40);

  const avatarUrl =
    typeof payload.picture === 'string' &&
    /^https:\/\/.+/i.test(payload.picture)
      ? payload.picture
      : null;

let userId;
let transactionError;

for (let attempt = 0; attempt < 5; attempt += 1) {
  let tx;

  try {
    tx = await db.transaction('write');

    const linked = await tx.execute({
      sql: `SELECT id, google_sub, deleted_at
            FROM auth_users
            WHERE google_sub = ?
            LIMIT 1`,
      args: [googleSub],
    });

    if (linked.rows.length && linked.rows[0].deleted_at !== null) {
      throw authError(
        'GOOGLE_ACCOUNT_CONFLICT',
        'This Google account is associated with a deleted account.',
      );
    }

    if (linked.rows.length) {
      userId = linked.rows[0].id;
    } else {
      const existing = await tx.execute({
        sql: `SELECT id, google_sub, deleted_at
              FROM auth_users
              WHERE email = ?
              LIMIT 1`,
        args: [email],
      });

      if (existing.rows.length) {
        const account = existing.rows[0];

        if (
          account.deleted_at !== null ||
          (account.google_sub && account.google_sub !== googleSub)
        ) {
          throw authError(
            'GOOGLE_ACCOUNT_CONFLICT',
            'This email is already associated with another account.',
          );
        }

        const updated = await tx.execute({
          sql: `UPDATE auth_users
                SET google_sub = ?,
                    email_verified_at = COALESCE(email_verified_at, ?),
                    avatar_url = COALESCE(?, avatar_url),
                    updated_at = ?
                WHERE id = ?
                  AND deleted_at IS NULL
                  AND (google_sub IS NULL OR google_sub = ?)`,
          args: [googleSub, now, avatarUrl, now, account.id, googleSub],
        });

        if (updated.rowsAffected !== 1) {
          throw authError(
            'GOOGLE_ACCOUNT_CONFLICT',
            'This Google account could not be linked.',
          );
        }

        userId = account.id;
      } else {
        userId = generateId();

        await tx.execute({
          sql: `INSERT INTO auth_users (
                  id, email, display_name, password_hash, google_sub,
                  avatar_url, email_verified_at, created_at, updated_at
                )
                VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
          args: [
            userId,
            email,
            displayName,
            googleSub,
            avatarUrl,
            now,
            now,
            now,
          ],
        });
      }
    }

    await tx.commit();
    transactionError = null;
    break;
  } catch (error) {
    transactionError = error;

    if (tx) {
      try {
        await tx.rollback();
      } catch {
        // Preserve the original transaction error.
      }
    }

    if (!isRetryableTransactionError(error) || attempt === 4) {
      throw error;
    }

    await wait(25 * (2 ** attempt));
  }
}

if (transactionError) {
  throw transactionError;
}

  const createdSession = await createSession({ userId, userAgent });
  const session = await getSession(createdSession.token);

  if (!session) {
    throw new Error('Google session could not be restored.');
  }

  return {
    user: session.user,
    session: {
      token: createdSession.token,
      expiresAt: createdSession.expiresAt,
    },
  };
}
