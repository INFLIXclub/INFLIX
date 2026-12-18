import { ensureAuthSchema, getAuthDb } from '../db.js';
import {
  generateId,
  generateOtp,
  hashAuthToken,
  hashPassword,
  verifyPassword,
  constantTimeEqual,
} from './security.js';
import { consumeRateLimit } from './rateLimit.js';
import { sendAuthCodeEmail } from './email.js';
import { revokeAllUserSessions } from './sessions.js';

const OTP_TTL_SECONDS = 15 * 60;
const MAX_OTP_ATTEMPTS = 5;

function normalizeEmail(email) {
  if (typeof email !== 'string') {
    throw new Error('A valid email address is required.');
  }

  const normalized = email.trim().toLowerCase();

  if (
    normalized.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    throw new Error('Please enter a valid email address.');
  }

  return normalized;
}

export function validateDisplayName(name) {
  if (typeof name !== 'string') {
    throw new Error('A display name is required.');
  }

  const value = name.trim();

  if (value.length < 2 || value.length > 40) {
    throw new Error('Display name must contain 2–40 characters.');
  }

  return value;
}

function otpHash(userId, code, purpose = 'email_verification') {
  return hashAuthToken(`${purpose}:${userId}:${code}`);
}

async function createVerificationToken(tx, userId, now) {
  const code = generateOtp();
  const tokenId = generateId();

  await tx.execute({
    sql: `
      UPDATE auth_tokens
      SET consumed_at = ?
      WHERE user_id = ?
        AND purpose = 'email_verification'
        AND consumed_at IS NULL
    `,
    args: [now, userId],
  });

  await tx.execute({
    sql: `
      INSERT INTO auth_tokens (
        id, user_id, token_hash, purpose,
        expires_at, attempts, created_at
      )
      VALUES (?, ?, ?, 'email_verification', ?, 0, ?)
    `,
    args: [
      tokenId,
      userId,
      otpHash(userId, code),
      now + OTP_TTL_SECONDS,
      now,
    ],
  });

  return code;
}

async function sendVerificationEmail(email, code) {
  try {
    await sendAuthCodeEmail({
      to: email,
      code,
      purpose: 'email_verification',
    });
  } catch {
    const error = new Error(
      'Your account was created, but the verification email could not be sent. Please try resending the code.',
    );
    error.code = 'EMAIL_DELIVERY_FAILED';
    throw error;
  }
}

export async function registerAccount({
  email,
  password,
  displayName,
}) {
  await ensureAuthSchema();

  const normalizedEmail = normalizeEmail(email);
  const name = validateDisplayName(displayName);

  const rate = await consumeRateLimit({
    scope: 'signup',
    identifier: normalizedEmail,
    limit: 5,
    windowSeconds: 60 * 60,
  });

  if (!rate.allowed) {
    const error = new Error('Too many signup attempts. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  if (
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > 128
  ) {
    throw new Error('Password must contain between 8 and 128 characters.');
  }

  const db = getAuthDb();
  const passwordHash = await hashPassword(password);
  const userId = generateId();
  const now = Math.floor(Date.now() / 1000);

  const tx = await db.transaction('write');

  let code;

  try {
    const existing = await tx.execute({
      sql: `
        SELECT id
        FROM auth_users
        WHERE email = ? COLLATE NOCASE
        LIMIT 1
      `,
      args: [normalizedEmail],
    });

    if (existing.rows.length > 0) {
      const error = new Error(
        'An account with this email already exists. Please sign in or request a new verification code.',
      );
      error.code = 'ACCOUNT_EXISTS';
      throw error;
    }

    await tx.execute({
      sql: `
        INSERT INTO auth_users (
          id, email, display_name, password_hash,
          email_verified_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, NULL, ?, ?)
      `,
      args: [
        userId,
        normalizedEmail,
        name,
        passwordHash,
        now,
        now,
      ],
    });

    code = await createVerificationToken(tx, userId, now);

    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});

    const isEmailConflict =
      /UNIQUE constraint failed:\s*auth_users\.email/i.test(
        String(error?.message || ''),
      );

    if (isEmailConflict) {
      const conflict = new Error(
        'An account with this email already exists. Please sign in or request a new verification code.',
      );
      conflict.code = 'ACCOUNT_EXISTS';
      throw conflict;
    }

    throw error;
  } finally {
    tx.close();
  }

  await sendVerificationEmail(normalizedEmail, code);

  return {
    userId,
    email: normalizedEmail,
    displayName: name,
    verificationRequired: true,
  };
}

export async function verifyEmail({ email, code }) {
  await ensureAuthSchema();

  const normalizedEmail = normalizeEmail(email);

  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw new Error('Enter the six-digit verification code.');
  }

  const rate = await consumeRateLimit({
    scope: 'verify-email',
    identifier: normalizedEmail,
    limit: 10,
    windowSeconds: 15 * 60,
  });

  if (!rate.allowed) {
    const error = new Error('Too many verification attempts. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const tx = await db.transaction('write');

  let outcome = 'INVALID';

  try {
    const userResult = await tx.execute({
      sql: `
        SELECT id, email_verified_at
        FROM auth_users
        WHERE email = ? COLLATE NOCASE
          AND deleted_at IS NULL
        LIMIT 1
      `,
      args: [normalizedEmail],
    });

    const user = userResult.rows[0];

    if (!user) {
      outcome = 'INVALID';
    } else if (user.email_verified_at !== null) {
      outcome = 'ALREADY_VERIFIED';
    } else {
      const tokenResult = await tx.execute({
        sql: `
          SELECT id, token_hash, expires_at, attempts
          FROM auth_tokens
          WHERE user_id = ?
            AND purpose = 'email_verification'
            AND consumed_at IS NULL
          ORDER BY created_at DESC
          LIMIT 1
        `,
        args: [user.id],
      });

      const token = tokenResult.rows[0];

      if (!token) {
        outcome = 'EXPIRED';
      } else if (
        Number(token.expires_at) <= now ||
        Number(token.attempts) >= MAX_OTP_ATTEMPTS
      ) {
        await tx.execute({
          sql: 'UPDATE auth_tokens SET consumed_at = ? WHERE id = ?',
          args: [now, token.id],
        });
        outcome = 'EXPIRED';
      } else if (
        !constantTimeEqual(
          String(token.token_hash),
          otpHash(String(user.id), code),
        )
      ) {
        const nextAttempts = Number(token.attempts) + 1;

        await tx.execute({
          sql: `
            UPDATE auth_tokens
            SET attempts = ?,
                consumed_at = CASE WHEN ? >= ? THEN ? ELSE consumed_at END
            WHERE id = ?
              AND consumed_at IS NULL
          `,
          args: [
            nextAttempts,
            nextAttempts,
            MAX_OTP_ATTEMPTS,
            now,
            token.id,
          ],
        });

        outcome = 'INVALID';
      } else {
        const consumed = await tx.execute({
          sql: `
            UPDATE auth_tokens
            SET consumed_at = ?
            WHERE id = ?
              AND consumed_at IS NULL
              AND expires_at > ?
              AND attempts < ?
          `,
          args: [now, token.id, now, MAX_OTP_ATTEMPTS],
        });

        if (Number(consumed.rowsAffected) !== 1) {
          outcome = 'EXPIRED';
        } else {
          await tx.execute({
            sql: `
              UPDATE auth_users
              SET email_verified_at = ?,
                  updated_at = ?
              WHERE id = ?
                AND email_verified_at IS NULL
            `,
            args: [now, now, user.id],
          });

          outcome = 'VERIFIED';
        }
      }
    }

    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }

  if (outcome === 'VERIFIED') {
    return { verified: true, email: normalizedEmail };
  }

  if (outcome === 'ALREADY_VERIFIED') {
    return { verified: true, alreadyVerified: true, email: normalizedEmail };
  }

  if (outcome === 'EXPIRED') {
    const error = new Error('Your verification code has expired. Please request a new one.');
    error.code = 'OTP_EXPIRED';
    throw error;
  }

  const error = new Error('The verification code is incorrect.');
  error.code = 'INVALID_OTP';
  throw error;
}

export async function resendVerification({ email }) {
  await ensureAuthSchema();

  const normalizedEmail = normalizeEmail(email);

  const rate = await consumeRateLimit({
    scope: 'resend-verification',
    identifier: normalizedEmail,
    limit: 3,
    windowSeconds: 60 * 60,
  });

  if (!rate.allowed) {
    const error = new Error('Too many requests. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);

  const tx = await db.transaction('write');

  let userId;
  let code;

  try {
    const result = await tx.execute({
      sql: `
        SELECT id, email_verified_at
        FROM auth_users
        WHERE email = ? COLLATE NOCASE
          AND deleted_at IS NULL
        LIMIT 1
      `,
      args: [normalizedEmail],
    });

    const user = result.rows[0];

    if (!user || user.email_verified_at !== null) {
      await tx.commit();
      return { accepted: true };
    }

    userId = String(user.id);
    code = await createVerificationToken(tx, userId, now);

    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }

  await sendVerificationEmail(normalizedEmail, code);

  return { accepted: true };
}


export async function loginAccount({ email, password, userAgent = null }) {
  await ensureAuthSchema();

  const normalizedEmail = normalizeEmail(email);

  if (typeof password !== 'string' || !password || password.length > 128) {
    throw new Error('Invalid email or password.');
  }

  const rate = await consumeRateLimit({
    scope: 'login',
    identifier: normalizedEmail,
    limit: 10,
    windowSeconds: 15 * 60,
  });

  if (!rate.allowed) {
    const error = new Error('Too many login attempts. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  const result = await getAuthDb().execute({
    sql: `
      SELECT id, email, display_name, password_hash,
             email_verified_at, avatar_url
      FROM auth_users
      WHERE email = ? COLLATE NOCASE
        AND deleted_at IS NULL
      LIMIT 1
    `,
    args: [normalizedEmail],
  });

  const user = result.rows[0];

  if (!user || !user.password_hash) {
    const error = new Error('Invalid email or password.');
    error.code = 'INVALID_CREDENTIALS';
    throw error;
  }

  const validPassword = await verifyPassword(
    password,
    String(user.password_hash),
  );

  if (!validPassword) {
    const error = new Error('Invalid email or password.');
    error.code = 'INVALID_CREDENTIALS';
    throw error;
  }

  if (user.email_verified_at === null) {
    const error = new Error('Please verify your email before signing in.');
    error.code = 'EMAIL_NOT_VERIFIED';
    throw error;
  }

  const { createSession } = await import('./sessions.js');

  const session = await createSession({
    userId: String(user.id),
    userAgent,
  });

  return {
    user: {
      id: String(user.id),
      email: String(user.email),
      displayName: String(user.display_name),
      avatarUrl: user.avatar_url ? String(user.avatar_url) : null,
    },
    session: {
      token: session.token,
      expiresAt: session.expiresAt,
    },
  };
}

export async function requestPasswordReset({ email }) {
  await ensureAuthSchema();
  const normalizedEmail = normalizeEmail(email);

  const rate = await consumeRateLimit({
    scope: 'password-reset-request',
    identifier: normalizedEmail,
    limit: 3,
    windowSeconds: 60 * 60,
  });
  if (!rate.allowed) {
    const error = new Error('Too many requests. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const tx = await db.transaction('write');
  let recipient = null;
  let userId = null;
  let code = null;

  try {
    const result = await tx.execute({
      sql: `SELECT id, email, password_hash, email_verified_at
            FROM auth_users
            WHERE email = ? COLLATE NOCASE AND deleted_at IS NULL
            LIMIT 1`,
      args: [normalizedEmail],
    });
    const user = result.rows[0];

    // Always return the same public response to avoid account enumeration.
    if (user && user.password_hash && user.email_verified_at !== null) {
      userId = String(user.id);
      recipient = String(user.email);
      code = generateOtp();
      await tx.execute({
        sql: `UPDATE auth_tokens SET consumed_at = ?
              WHERE user_id = ? AND purpose = 'password_reset'
                AND consumed_at IS NULL`,
        args: [now, userId],
      });
      await tx.execute({
        sql: `INSERT INTO auth_tokens
              (id, user_id, token_hash, purpose, expires_at, attempts, created_at)
              VALUES (?, ?, ?, 'password_reset', ?, 0, ?)`,
        args: [generateId(), userId, otpHash(userId, code, 'password_reset'), now + OTP_TTL_SECONDS, now],
      });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }

  if (recipient && code) {
    try {
      await sendAuthCodeEmail({ to: recipient, code, purpose: 'password_reset' });
    } catch {
      const error = new Error('We could not send the reset email. Please try again later.');
      error.code = 'EMAIL_DELIVERY_FAILED';
      throw error;
    }
  }

  return { accepted: true };
}

export async function resetPassword({ email, code, newPassword }) {
  await ensureAuthSchema();
  const normalizedEmail = normalizeEmail(email);
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw new Error('Enter the six-digit reset code.');
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    throw new Error('Password must contain between 8 and 128 characters.');
  }

  const rate = await consumeRateLimit({
    scope: 'password-reset-verify',
    identifier: normalizedEmail,
    limit: 10,
    windowSeconds: 15 * 60,
  });
  if (!rate.allowed) {
    const error = new Error('Too many attempts. Please try again later.');
    error.code = 'RATE_LIMITED';
    error.retryAfterSeconds = rate.retryAfterSeconds;
    throw error;
  }

  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);
  const tx = await db.transaction('write');
  let userId = null;
  let outcome = 'INVALID';

  try {
    const userResult = await tx.execute({
      sql: `SELECT id FROM auth_users
            WHERE email = ? COLLATE NOCASE AND deleted_at IS NULL
            LIMIT 1`,
      args: [normalizedEmail],
    });
    const user = userResult.rows[0];

    if (user) {
      userId = String(user.id);
      const tokenResult = await tx.execute({
        sql: `SELECT id, token_hash, expires_at, attempts
              FROM auth_tokens
              WHERE user_id = ? AND purpose = 'password_reset'
                AND consumed_at IS NULL
              ORDER BY created_at DESC LIMIT 1`,
        args: [userId],
      });
      const token = tokenResult.rows[0];

      if (token && Number(token.expires_at) > now && Number(token.attempts) < MAX_OTP_ATTEMPTS) {
        const matches = constantTimeEqual(
          String(token.token_hash),
          otpHash(userId, code, 'password_reset'),
        );
        if (matches) {
          const passwordHash = await hashPassword(newPassword);
          const consumed = await tx.execute({
            sql: `UPDATE auth_tokens SET consumed_at = ?
                  WHERE id = ? AND consumed_at IS NULL
                    AND expires_at > ? AND attempts < ?`,
            args: [now, token.id, now, MAX_OTP_ATTEMPTS],
          });
          if (Number(consumed.rowsAffected) === 1) {
            await tx.execute({
              sql: `UPDATE auth_users SET password_hash = ?, updated_at = ?
                    WHERE id = ? AND deleted_at IS NULL`,
              args: [passwordHash, now, userId],
            });
            await tx.execute({
              sql: `UPDATE auth_tokens SET consumed_at = ?
                    WHERE user_id = ? AND purpose = 'password_reset'
                      AND consumed_at IS NULL`,
              args: [now, userId],
            });
            outcome = 'RESET';
          }
        } else {
          const attempts = Number(token.attempts) + 1;
          await tx.execute({
            sql: `UPDATE auth_tokens SET attempts = ?,
                    consumed_at = CASE WHEN ? >= ? THEN ? ELSE consumed_at END
                  WHERE id = ? AND consumed_at IS NULL`,
            args: [attempts, attempts, MAX_OTP_ATTEMPTS, now, token.id],
          });
        }
      } else if (token) {
        await tx.execute({
          sql: 'UPDATE auth_tokens SET consumed_at = ? WHERE id = ?',
          args: [now, token.id],
        });
        outcome = 'EXPIRED';
      }
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => {});
    throw error;
  } finally {
    tx.close();
  }

  if (outcome === 'RESET' && userId) {
    await revokeAllUserSessions(userId);
    return { reset: true };
  }
  if (outcome === 'EXPIRED') {
    const error = new Error('Your reset code has expired. Request a new one.');
    error.code = 'OTP_EXPIRED';
    throw error;
  }
  const error = new Error('The reset code is incorrect or has expired.');
  error.code = 'INVALID_OTP';
  throw error;
}