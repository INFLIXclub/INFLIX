const COOKIE_NAME = 'inflix_session';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

function cookieOptions({ secure = false } = {}) {
  return [
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function getSessionCookieName() {
  return COOKIE_NAME;
}

export function createSessionCookie(token, { secure = false } = {}) {
  if (
    typeof token !== 'string' ||
    !/^[A-Za-z0-9_-]{40,60}$/.test(token)
  ) {
    throw new Error('Invalid session token.');
  }

  return `${COOKIE_NAME}=${token}; ${cookieOptions({ secure })}`;
}

export function clearSessionCookie({ secure = false } = {}) {
  return [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function readSessionCookie(header) {
  if (typeof header !== 'string') return null;

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;

    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    if (name === COOKIE_NAME) {
      return /^[A-Za-z0-9_-]{40,60}$/.test(value) ? value : null;
    }
  }

  return null;
}
