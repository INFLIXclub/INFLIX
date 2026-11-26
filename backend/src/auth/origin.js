function normalizeOrigin(value) {
  if (typeof value !== 'string' || !value) return null;

  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isAllowedAuthOrigin(req) {
  const requestOrigin = normalizeOrigin(req.headers?.origin);

  // Browser-based authentication POST requests must include Origin.
  if (!requestOrigin) return false;

  const configuredOrigin = normalizeOrigin(process.env.APP_ORIGIN);

  if (configuredOrigin && requestOrigin === configuredOrigin) {
    return true;
  }

  const host = req.headers?.host;
  if (typeof host !== 'string' || !host) return false;

  // Vercel terminates HTTPS before forwarding requests to serverless functions.
  const protocol = process.env.VERCEL
    ? 'https:'
    : req.protocol === 'https'
      ? 'https:'
      : 'http:';

  return requestOrigin === normalizeOrigin(`${protocol}//${host}`);
}
