import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OAuth2Client } from 'google-auth-library';

// Isolate this test suite from the real Turso database.
const testDirectory = mkdtempSync(join(tmpdir(), 'inflix-google-test-'));

process.env.TURSO_DATABASE_URL = `file:${join(testDirectory, 'auth.db')}`;
process.env.TURSO_AUTH_TOKEN = 'local-test-token';
process.env.AUTH_TOKEN_PEPPER = 'a'.repeat(64);
process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

const { loginWithGoogle } = await import(
  '../backend/src/auth/services/google.js'
);
const { getAuthDb, ensureAuthSchema } = await import(
  '../backend/src/auth/db.js'
);
const { OAuth2Client: GoogleClient } = await import('google-auth-library');

const originalVerify = GoogleClient.prototype.verifyIdToken;

let mockPayload;

GoogleClient.prototype.verifyIdToken = async ({ idToken, audience }) => {
  assert.equal(audience, process.env.GOOGLE_CLIENT_ID);

  if (idToken === 'invalid-token') {
    throw new Error('Invalid token');
  }

  return {
    getPayload: () => mockPayload,
  };
};

const validGooglePayload = (overrides = {}) => ({
  sub: 'google-user-001',
  email: 'google@example.com',
  email_verified: true,
  name: 'Google User',
  picture: 'https://example.com/avatar.jpg',
  ...overrides,
});

before(async () => {
  await ensureAuthSchema();
});

after(async () => {
  GoogleClient.prototype.verifyIdToken = originalVerify;

  rmSync(testDirectory, {
    recursive: true,
    force: true,
  });
});

test('rejects requests when the Google Client ID is missing', async () => {
  const original = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;

  try {
    await assert.rejects(
      loginWithGoogle({ credential: 'test-token' }),
      (error) => error.code === 'GOOGLE_AUTH_NOT_CONFIGURED',
    );
  } finally {
    process.env.GOOGLE_CLIENT_ID = original;
  }
});

test('rejects an empty Google credential', async () => {
  await assert.rejects(
    loginWithGoogle({ credential: '' }),
    (error) => error.code === 'GOOGLE_TOKEN_INVALID',
  );
});

test('rejects an invalid Google token', async () => {
  await assert.rejects(
    loginWithGoogle({ credential: 'invalid-token' }),
    (error) => error.code === 'GOOGLE_TOKEN_INVALID',
  );
});

test('rejects an unverified Google email', async () => {
  mockPayload = validGooglePayload({ email_verified: false });

  await assert.rejects(
    loginWithGoogle({ credential: 'valid-token' }),
    (error) => error.code === 'GOOGLE_EMAIL_UNVERIFIED',
  );
});

test('creates a Google account and session', async () => {
  mockPayload = validGooglePayload();

  const result = await loginWithGoogle({
    credential: 'valid-token',
    userAgent: 'INFLIX Google Test',
  });

  assert.equal(result.user.email, 'google@example.com');
  assert.equal(result.user.displayName, 'Google User');
  assert.ok(result.session.token);
  assert.ok(result.session.expiresAt > Math.floor(Date.now() / 1000));

  const db = getAuthDb();

  const account = await db.execute({
    sql: 'SELECT google_sub, email_verified_at FROM auth_users WHERE email = ?',
    args: ['google@example.com'],
  });

  assert.equal(account.rows.length, 1);
  assert.equal(account.rows[0].google_sub, 'google-user-001');
  assert.ok(account.rows[0].email_verified_at);
});

test('links Google to an existing verified email account', async () => {
  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);

  await db.execute({
    sql: `INSERT INTO auth_users (
      id, email, display_name, password_hash,
      email_verified_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      'existing-account-001',
      'existing@example.com',
      'Existing User',
      'existing-password-hash',
      now,
      now,
      now,
    ],
  });

  mockPayload = validGooglePayload({
    sub: 'google-existing-001',
    email: 'existing@example.com',
    name: 'Existing User',
  });

  const result = await loginWithGoogle({
    credential: 'valid-token',
  });

  assert.equal(result.user.id, 'existing-account-001');

  const linked = await db.execute({
    sql: 'SELECT google_sub FROM auth_users WHERE id = ?',
    args: ['existing-account-001'],
  });

  assert.equal(linked.rows[0].google_sub, 'google-existing-001');
});

test('rejects linking when another Google account is already linked', async () => {
  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);

  await db.execute({
    sql: `INSERT INTO auth_users (
      id, email, display_name, google_sub,
      email_verified_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      'conflict-account-001',
      'conflict@example.com',
      'Conflict User',
      'different-google-sub',
      now,
      now,
      now,
    ],
  });

  mockPayload = validGooglePayload({
    sub: 'another-google-sub',
    email: 'conflict@example.com',
  });

  await assert.rejects(
    loginWithGoogle({ credential: 'valid-token' }),
    (error) => error.code === 'GOOGLE_ACCOUNT_CONFLICT',
  );
});
test('rejects sign-in for a deleted Google account', async () => {
  const db = getAuthDb();
  const now = Math.floor(Date.now() / 1000);

  await db.execute({
    sql: `INSERT INTO auth_users (
      id, email, display_name, google_sub,
      email_verified_at, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      'deleted-google-account',
      'deleted@example.com',
      'Deleted User',
      'deleted-google-sub',
      now,
      now,
      now,
      now,
    ],
  });

  mockPayload = validGooglePayload({
    sub: 'deleted-google-sub',
    email: 'deleted@example.com',
  });

  await assert.rejects(
    loginWithGoogle({ credential: 'valid-token' }),
    (error) => error.code === 'GOOGLE_ACCOUNT_CONFLICT',
  );
});
test('handles two simultaneous sign-ins for the same Google account', async () => {
  mockPayload = validGooglePayload({
    sub: 'google-concurrent-001',
    email: 'concurrent@example.com',
  });

  const results = await Promise.allSettled([
    loginWithGoogle({ credential: 'valid-token' }),
    loginWithGoogle({ credential: 'valid-token' }),
  ]);

  const failures = results.filter((result) => result.status === 'rejected');

  assert.equal(
    failures.length,
    0,
    failures.map((result) => result.reason?.message).join('; '),
  );

  const db = getAuthDb();

  const accounts = await db.execute({
    sql: 'SELECT id FROM auth_users WHERE google_sub = ?',
    args: ['google-concurrent-001'],
  });

  const sessions = await db.execute({
    sql: 'SELECT id FROM auth_sessions WHERE user_id = ?',
    args: [accounts.rows[0].id],
  });

  assert.equal(accounts.rows.length, 1);
  assert.equal(sessions.rows.length, 2);
});

test('display name changes persist on the signed-in session only', async () => {
  const { authHandler } = await import('../backend/src/auth/http.js');
  const { getSession } = await import('../backend/src/auth/services/sessions.js');
  mockPayload = validGooglePayload({ sub: 'rename-test', email: 'rename@example.com' });
  const { session } = await loginWithGoogle({ credential: 'valid-token' });
  const save = async (name, cookie = '') => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; },
    };
    await authHandler({
      method: 'POST', params: { action: 'display-name' },
      headers: { cookie, host: 'localhost', origin: 'http://localhost' },
      body: { name, id: 'another-user' },
    }, res);
    return res.statusCode;
  };
  const cookie = 'inflix_session=' + session.token;
  assert.equal(await save('Alex'), 401);
  assert.equal(await save(' ', cookie), 400);
  assert.equal(await save(' Alex   Jay ', cookie), 200);
  assert.equal((await getSession(session.token)).user.displayName, 'Alex Jay');
});
