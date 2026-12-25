const HOSTS = new Set(['rumble.com', 'www.rumble.com']);

export function rumbleVideoUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;

  try {
    const url = new URL(value);

    if (
      url.protocol !== 'https:' ||
      !HOSTS.has(url.hostname) ||
      url.username ||
      url.password ||
      url.port ||
      !/^\/v[a-z0-9]+(?:-[^/]+)?\.html$/i.test(url.pathname)
    ) return null;

    return `https://rumble.com${url.pathname}`;
  } catch {
    return null;
  }
}

export async function resolveRumble(value) {
  const url = rumbleVideoUrl(value);

  if (!url) throw new Error('Invalid Rumble video link.');

  const endpoint = new URL(
    'https://rumble.com/api/Media/oembed.json'
  );
  endpoint.searchParams.set('url', url);

  const response = await fetch(endpoint, {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error('Rumble could not resolve this video.');
  }

  const data = await response.json();

  const match = typeof data.html === 'string'
    ? data.html.match(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)
    : null;

  if (!match || data.type !== 'video') {
    throw new Error('This Rumble video cannot be embedded.');
  }

  const embed = new URL(match[1]);

  if (
    embed.protocol !== 'https:' ||
    !HOSTS.has(embed.hostname) ||
    embed.username ||
    embed.password ||
    embed.port ||
    !/^\/embed\/v[a-z0-9]+\/?$/i.test(embed.pathname)
  ) {
    throw new Error('Rumble returned an unsupported player URL.');
  }

  return `https://rumble.com${embed.pathname}`;
}

const hits = new Map();

export async function rumbleHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const now = Date.now();

  for (const [key, hit] of hits) {
    if (now - hit.at >= 60_000) hits.delete(key);
  }

  const address = req.ip || req.socket?.remoteAddress || 'unknown';
  const hit = hits.get(address) || { at: now, count: 0 };

  if (++hit.count > 30) {
    return res.status(429).json({
      error: 'Too many requests. Please try again in a minute.',
    });
  }

  hits.set(address, hit);

  if (!rumbleVideoUrl(req.body?.url)) {
    return res.status(400).json({ error: 'Invalid Rumble video link.' });
  }

  try {
    const url = await resolveRumble(req.body.url);
    return res.status(200).json({ url });
  } catch {
    return res.status(422).json({
      error: 'Could not load this Rumble video. Try another public video.',
    });
  }
}
