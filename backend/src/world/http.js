import { streamWorld, notifyWorld } from './live.js';
import { lookupPosters } from './posters.js';
import { ensureAuthSchema } from '../auth/db.js';
import { readSessionCookie } from '../auth/cookies.js';
import { getSession } from '../auth/services/sessions.js';
import { consumeRateLimit } from '../auth/services/rateLimit.js';
import { isAllowedAuthOrigin } from '../auth/origin.js';
import { worldAction, WorldError, cleanWorld } from './service.js';

export async function worldHandler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (
      req.method === 'GET' &&
      process.env.CRON_SECRET &&
      req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET
    ) {
      await ensureAuthSchema();
      await cleanWorld();
      return res.json({ ok: true });
    }
    if (req.method !== 'POST' || !isAllowedAuthOrigin(req))
      return res.status(403).json({ error: 'Request unavailable.' });
    const token = readSessionCookie(req.headers.cookie);
    const session = token && (await getSession(token));
    if (!session || session.user.id !== req.body?.account)
      return res.status(401).json({ error: 'Sign in again to continue.' });
    const read = ['view', 'heartbeat', 'listen', 'posters'].includes(req.body.action);
    const rate = await consumeRateLimit({
      scope: read ? 'world:read' : 'world:write',
      identifier: session.user.id,
      limit: read ? 100 : 40,
      windowSeconds: 60,
    });
    if (!rate.allowed) return res.status(429).json({ error: 'Please pause for a moment.' });
    const { action, section, title } = req.body;
    const user = session.user.id;
    if (action === 'listen') return streamWorld(res, user, section);
    if (action === 'posters') return res.json({ items: await lookupPosters(title) });
    const { audience, ...result } = await worldAction(user, req.body);
    if (audience) await notifyWorld(audience.users, audience.sections);
    return res.json(result);
  } catch (error) {
    if (error instanceof WorldError) return res.status(409).json({ error: error.message });
    console.error('World request failed', error.code);
    return res.status(503).json({ error: 'World is temporarily unavailable.' });
  }
}

export function scheduleWorldCleanup() {
  if (!process.env.TURSO_DATABASE_URL) return;
  setInterval(
    () =>
      ensureAuthSchema()
        .then(() => cleanWorld())
        .catch(() => console.error('World cleanup failed')),
    300000,
  ).unref();
}
