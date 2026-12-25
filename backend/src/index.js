import { worldHandler, scheduleWorldCleanup } from './world/http.js';
import express from 'express';
import { rumbleHandler } from './rumble.js';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachRooms } from './rooms.js';
import { iceServers } from './ice.js';
import { sameSecret, uploadHandler } from './uploads.js';
import { authHandler } from './auth/http.js';
import { feedbackHandler } from './feedback.js';
import { createAiAuth, aiUpload, aiHandler, aiSessionHandler, aiAttachmentHandler } from './ai/routes.js';
import { createMemoryAiSessionStore } from './ai/memorySessions.js';
const FACEBOOK_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'fb.watch',
  'www.fb.watch',
]);

function validateFacebookUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (
    url.protocol !== 'https:' ||
    !FACEBOOK_HOSTS.has(url.hostname.toLowerCase()) ||
    url.port ||
    url.username ||
    url.password
  ) {
    return null;
  }

  return url;
}

function isFacebookVideoUrl(url) {
  return (
    /^\/reel\/[^/]+\/?$/i.test(url.pathname) ||
    /^\/videos\/[^/]+\/?$/i.test(url.pathname) ||
    /^\/watch\/?$/i.test(url.pathname) ||
    /^\/video\.php$/i.test(url.pathname)
  );
}

async function resolveFacebookShortlink(value) {
  let current = validateFacebookUrl(value);

  if (!current || !/^\/share\/r\/[^/]+\/?$/i.test(current.pathname)) {
    throw new Error('Invalid Facebook Reel share link.');
  }

  for (let i = 0; i < 6; i++) {
    const response = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: 'text/html',
        'User-Agent': 'Mozilla/5.0 (compatible; INFLIX/1.0)',
      },
    });

    const location = response.headers.get('location');

    // We only need redirect headers, never the Facebook page contents.
    await response.body?.cancel().catch(() => {});

    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      const next = validateFacebookUrl(new URL(location, current).href);

      if (!next) {
        throw new Error('Facebook redirected to an unsupported address.');
      }

      current = next;
      if (isFacebookVideoUrl(current)) return current.href;
      continue;
    }

    if (response.status >= 200 && response.status < 300) {
      if (isFacebookVideoUrl(current)) return current.href;
      throw new Error('Facebook did not provide a public Reel permalink.');
    }

    throw new Error('Facebook could not resolve this Reel link.');
  }

  throw new Error('Facebook Reel link has too many redirects.');
}

// The resolver makes a request to Facebook for whoever asks, so it is limited per address.
// (Behind a reverse proxy, set `app.set('trust proxy', 1)` so each visitor is counted by
// their own address rather than the proxy's.)
const RESOLVE_LIMIT = 30;
const resolveHits = new Map();
function resolveLimited(address) {
  const now = Date.now();
  const hit = resolveHits.get(address);
  if (!hit || now - hit.at > 60_000) {
    resolveHits.set(address, { at: now, count: 1 });
    return false;
  }
  return ++hit.count > RESOLVE_LIMIT;
}
setInterval(() => {
  const now = Date.now();
  for (const [address, hit] of resolveHits) if (now - hit.at > 60_000) resolveHits.delete(address);
}, 60_000).unref();

const app = express();
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self)');
  next();
});

// Authentication API
app.post('/api/world', express.json({ limit: '160kb' }), worldHandler);
scheduleWorldCleanup();
app.all('/api/auth/:action', express.json({ limit: '16kb' }), authHandler);

// Feedback API
app.post(
  '/api/feedback',
  express.json({ limit: '8kb' }),
  feedbackHandler,
);

const server = createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 100_000,
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    let allowed = !origin;
    try {
      allowed ||= origin === process.env.APP_ORIGIN || new URL(origin).host === req.headers.host;
    } catch {
      /* invalid origin */
    }
    cb(null, allowed);
  },
});
const aiSessions = createMemoryAiSessionStore({ ttlSeconds: null, maxMessages: null });
const { rooms } = attachRooms(io, { aiSessions });
app.locals.aiSessions = aiSessions;
app.locals.io = io;

const aiAuth = createAiAuth((roomCode, participantId, participantToken) => {
  const person = rooms.get(roomCode)?.people.get(participantId);
  return person && sameSecret(person.token, participantToken)
    ? { id: person.id, name: person.name }
    : null;
});

app.get('/api/ai/session', aiAuth, aiSessionHandler);
app.get('/api/ai/attachment', aiAuth, aiAttachmentHandler);

app.post(
  '/api/ai/respond',
  aiAuth,
  aiUpload,
  aiHandler,
);

app.post('/api/upload', express.json(), (req, res) =>
  uploadHandler(req, res, (code, id, token) => {
    const person = rooms.get(code)?.people.get(id);
    return !!person && sameSecret(person.token, token);
  }),
);
app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.get('/api/ice', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ iceServers: await iceServers() });
});

app.post('/api/facebook/resolve', express.json({ limit: '2kb' }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (resolveLimited(req.ip)) {
    return res.status(429).json({ error: 'Too many requests. Please try again in a minute.' });
  }
  try {
    const url = await resolveFacebookShortlink(req.body?.url);
    res.json({ url });
  } catch (error) {
    res.status(422).json({
      error: error instanceof Error ? error.message : 'Could not resolve this Facebook Reel.',
    });
  }
});

app.post('/api/rumble/resolve', express.json({ limit: '2kb' }), rumbleHandler);

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
app.use(express.static(dist));
app.get('/{*path}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
server.listen(Number(process.env.PORT) || 3001, '0.0.0.0', () =>
  console.log(`inflix server ready on port ${process.env.PORT || 3001}`),
);