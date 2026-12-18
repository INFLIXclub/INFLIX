import { getAuthDb } from './db.js';
import {
  validateDisplayName,
  registerAccount,
  verifyEmail,
  resendVerification,
  loginAccount,
  requestPasswordReset,
  resetPassword,
} from './services/accounts.js';

import {
  getSession,
  revokeSession,
} from './services/sessions.js';

import { consumeRateLimit } from './services/rateLimit.js';
import {
  createSessionCookie,
  clearSessionCookie,
  readSessionCookie,
} from './cookies.js';

import { isAllowedAuthOrigin } from './origin.js';
import { getClientAddress } from './request.js';
import { loginWithGoogle } from './services/google.js';

const RATE_LIMITS = {
  'display-name': { limit: 10, windowSeconds: 900 },
  signup: { limit: 10, windowSeconds: 3600 },
  verify: { limit: 20, windowSeconds: 900 },
  resend: { limit: 10, windowSeconds: 3600 },
  login: { limit: 30, windowSeconds: 900 },
  logout: { limit: 60, windowSeconds: 900 },
  google: { limit: 20, windowSeconds: 900 },
  forgot: { limit: 10, windowSeconds: 900 },
  reset: { limit: 15, windowSeconds: 900 },
};

function sendError(res, status, code, message) {
  return res.status(status).json({
    ok: false,
    error: { code, message },
  });
}

function getAction(req) {
  return req.params?.action || req.query?.action || null;
}

function isSecureRequest(req) {
  return process.env.VERCEL === '1' || req.secure === true;
}

function getSessionToken(req) {
  return readSessionCookie(req.headers?.cookie);
}

function mapServiceError(error) {
  const code = error?.code;

  const knownErrors = {
  ACCOUNT_EXISTS: [
    409,
    'ACCOUNT_EXISTS',
    'An account with this email already exists. Please sign in.',
  ],
  INVALID_CREDENTIALS: [
    401,
    'INVALID_CREDENTIALS',
    'Invalid email or password.',
  ],
  EMAIL_NOT_VERIFIED: [
    403,
    'EMAIL_NOT_VERIFIED',
    'Please verify your email before signing in.',
  ],
  EMAIL_DELIVERY_FAILED: [
    503,
    'EMAIL_DELIVERY_FAILED',
    'We could not send the email. Please try again later.',
  ],
  GOOGLE_TOKEN_INVALID: [
    401,
    'GOOGLE_TOKEN_INVALID',
    'Google sign-in could not be verified.',
  ],
  GOOGLE_EMAIL_UNVERIFIED: [
    403,
    'GOOGLE_EMAIL_UNVERIFIED',
    'A verified Google email address is required.',
  ],
  GOOGLE_ACCOUNT_CONFLICT: [
    409,
    'GOOGLE_ACCOUNT_CONFLICT',
    'This Google account is already associated with another account.',
  ],
  GOOGLE_AUTH_NOT_CONFIGURED: [
    503,
    'GOOGLE_AUTH_NOT_CONFIGURED',
    'Google sign-in is temporarily unavailable.',
  ],
};

  if (knownErrors[code]) return knownErrors[code];

  if (code === 'RATE_LIMITED') {
    return [
      429,
      'RATE_LIMITED',
      'Too many attempts. Please try again later.',
    ];
  }

    return [
    500,
    'INTERNAL_SERVER_ERROR',
    'Something went wrong. Please try again later.',
    ];
}

async function enforceRateLimit(req, res, action) {
  const config = RATE_LIMITS[action];
  if (!config) return true;

  const result = await consumeRateLimit({
    scope: `auth:${action}:ip`,
    identifier: getClientAddress(req),
    limit: config.limit,
    windowSeconds: config.windowSeconds,
  });

  if (result.allowed) return true;

  res.setHeader('Retry-After', String(result.retryAfterSeconds));

  sendError(
    res,
    429,
    'RATE_LIMITED',
    'Too many attempts. Please try again later.',
  );

  return false;
}

export async function authHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');

  const action = getAction(req);

  try {
    // Restore an existing session.
    if (action === 'me' && req.method === 'GET') {
      const token = getSessionToken(req);
      const session = token ? await getSession(token) : null;

      if (!session) {
        res.setHeader(
          'Set-Cookie',
          clearSessionCookie({ secure: isSecureRequest(req) }),
        );

        return res.json({ ok: true, user: null });
      }

      return res.json({
        ok: true,
        user: session.user,
      });
    }

    const allowedMethods = {
    'display-name': 'POST',
    signup: 'POST',
    verify: 'POST',
    resend: 'POST',
    login: 'POST',
    google: 'POST',
    logout: 'POST',
    forgot: 'POST',
    reset: 'POST',
    };

    if (!allowedMethods[action]) {
      return sendError(res, 404, 'NOT_FOUND', 'Authentication endpoint not found.');
    }

    if (req.method !== allowedMethods[action]) {
      res.setHeader('Allow', allowedMethods[action]);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    }

    // Protect state-changing requests against cross-origin submissions.
    if (!isAllowedAuthOrigin(req)) {
    return sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin not allowed.');
    }

    if (!(await enforceRateLimit(req, res, action))) {
      return;
    }

    const body = req.body && typeof req.body === 'object'
      ? req.body
      : {};

    if (action === 'display-name') {
      const token = getSessionToken(req);
      const session = token ? await getSession(token) : null;
      if (!session) return sendError(res, 401, 'UNAUTHENTICATED', 'Please sign in again.');

      let displayName;
      try {
        displayName = validateDisplayName(typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ') : '');
      } catch (error) {
        return sendError(res, 400, 'INVALID_NAME', error.message);
      }
      const result = await getAuthDb().execute({
        sql: 'UPDATE auth_users SET display_name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        args: [displayName, Math.floor(Date.now() / 1000), session.user.id],
      });
      if (Number(result.rowsAffected) !== 1) {
        return sendError(res, 401, 'UNAUTHENTICATED', 'Please sign in again.');
      }
      return res.json({ ok: true, user: { ...session.user, displayName } });
    }

    if (action === 'signup') {
      const result = await registerAccount({
        email: body.email,
        password: body.password,
        displayName: body.displayName,
      });

      return res.status(201).json({
        ok: true,
        ...result,
      });
    }

    if (action === 'verify') {
      const result = await verifyEmail({
        email: body.email,
        code: body.code,
      });

      return res.json({
        ok: true,
        ...result,
      });
    }

    if (action === 'resend') {
      const result = await resendVerification({
        email: body.email,
      });

      return res.json({
        ok: true,
        ...result,
      });
    }

    if (action === 'forgot') {
      const result = await requestPasswordReset({ email: body.email });
      return res.json({ ok: true, ...result });
    }

    if (action === 'reset') {
      const result = await resetPassword({
        email: body.email,
        code: body.code,
        newPassword: body.newPassword,
      });
      return res.json({ ok: true, ...result });
    }

    if (action === 'login') {
      const result = await loginAccount({
        email: body.email,
        password: body.password,
        userAgent: req.headers?.['user-agent'] || null,
      });

      const sessionToken =
        result.sessionToken ??
        result.token ??
        result.session?.token;

      if (!sessionToken) {
        throw new Error('Session creation failed.');
      }

      res.setHeader(
        'Set-Cookie',
        createSessionCookie(sessionToken, {
          secure: isSecureRequest(req),
        }),
      );

      return res.json({
        ok: true,
        user: result.user,
        expiresAt: result.session?.expiresAt ?? result.expiresAt,
      });
    }

    if (action === 'google') {
  const result = await loginWithGoogle({
    credential: body.credential,
    userAgent: req.headers?.['user-agent'] || null,
  });

  res.setHeader(
    'Set-Cookie',
    createSessionCookie(result.session.token, {
      secure: isSecureRequest(req),
    }),
  );

  return res.json({
    ok: true,
    user: result.user,
    expiresAt: result.session.expiresAt,
  });
}

    if (action === 'logout') {
      const token = getSessionToken(req);

      if (token) {
        await revokeSession(token);
      }

      res.setHeader(
        'Set-Cookie',
        clearSessionCookie({ secure: isSecureRequest(req) }),
      );

      return res.json({ ok: true });
    }
  } catch (error) {
    console.error('[INFLIX Auth]', error);

    const [status, code, message] = mapServiceError(error);

    return sendError(res, status, code, message);
  }
}