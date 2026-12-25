import { worldHandler, scheduleWorldCleanup } from './world/http.js';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

import {
  attachRedisRooms,
  getRoomMember,
  isRoomMember,
} from './redisRooms.js';

import {
  getAuthDb,
  ensureAuthSchema,
  closeAuthDb,
} from './auth/db.js';

import { authHandler } from './auth/http.js';
import { feedbackHandler } from './feedback.js';
import { iceServers } from './ice.js';
import { uploadHandler } from './uploads.js';

import {
  createAiAuth,
  aiUpload,
  aiHandler,
  aiSessionHandler,
  aiAttachmentHandler,
} from './ai/routes.js';

const port = Number(process.env.PORT || 3001);

const allowedOrigins = new Set(
  (process.env.APP_ORIGIN || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
);

let runtime;
let ready = false;
let shuttingDown = false;
let databaseReady = false;
let databaseHealthTimer;
let databaseHealthPending = false;

function startDatabaseHealthMonitor() {
  databaseHealthTimer = setInterval(async () => {
    if (shuttingDown || databaseHealthPending) return;

    databaseHealthPending = true;

    const deadline = setTimeout(() => {
      if (shuttingDown) return;

      if (databaseReady) {
        console.warn('[INFLIX] Database health check timed out.');
      }

      databaseReady = false;
    }, 5_000);

    deadline.unref();

    try {
      await getAuthDb().execute('SELECT 1');

      if (!shuttingDown) {
        if (!databaseReady) {
          console.log('[INFLIX] Database connectivity restored.');
        }

        databaseReady = true;
      }
    } catch {
      if (!shuttingDown) {
        if (databaseReady) {
          console.warn('[INFLIX] Database connectivity unavailable.');
        }

        databaseReady = false;
      }
    } finally {
      clearTimeout(deadline);
      databaseHealthPending = false;
    }
  }, 30_000);

  databaseHealthTimer.unref();
}

function isReady() {
  return (
    ready &&
    !shuttingDown &&
    runtime?.redis.status === 'ready' &&
    runtime?.subscriber.status === 'ready'
  );
}

const app = express();
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Referrer-Policy',
    'strict-origin-when-cross-origin',
  );
  next();
});

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});

app.get('/api/ready', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  const available = isReady() && databaseReady;

  res.status(available ? 200 : 503).json({
    ok: available,
  });
});

app.use('/api', (_req, res, next) => {
  if (!isReady()) {
    return res.status(503).json({
      error: 'Service temporarily unavailable.',
    });
  }

  next();
});

const server = createServer(app);

const io = new Server(server, {
  path: '/api/socket',
  transports: ['websocket'],
  maxHttpBufferSize: 100_000,

  allowRequest: (req, done) => {
    const origin = req.headers.origin;

    done(
      null,
      isReady() &&
        (!origin || allowedOrigins.has(origin)),
    );
  },
});

async function start() {
  if (!allowedOrigins.size) {
    throw new Error('APP_ORIGIN is required.');
  }

  if (!process.env.REDIS_URL) {
    throw new Error('REDIS_URL is required.');
  }

  // Initialize the SQL database and existing migrations.
  await ensureAuthSchema();
  await getAuthDb().execute('SELECT 1');
  databaseReady = true;

  // Initialize the persistent Redis room engine.
  runtime = await attachRedisRooms(io);

  const { redis, aiSessions } = runtime;

  app.locals.aiSessions = aiSessions;
  app.locals.io = io;

  const aiAuth = createAiAuth(
    (code, id, token) =>
      getRoomMember(redis, code, id, token),
  );

  const aiContext = (req, _res, next) => {
    req.aiSessions = aiSessions;
    req.aiProviderRedis = redis;
    req.aiIo = io;

    req.aiWithSessionLock = (callback) =>
      aiSessions.withSessionLock(
        {
          roomCode: req.aiRoomCode,
          mode: 'shared',
        },
        callback,
      );

    next();
  };

  app.post('/api/world', express.json({ limit: '160kb' }), worldHandler);
  scheduleWorldCleanup();
  app.all(
    '/api/auth/:action',
    express.json({ limit: '16kb' }),
    authHandler,
  );

  app.post(
    '/api/feedback',
    express.json({ limit: '8kb' }),
    feedbackHandler,
  );

  app.get(
    ['/api/ai/session', '/api/ai/sessions'],
    aiContext,
    aiAuth,
    aiSessionHandler,
  );

  app.get(
    '/api/ai/attachment',
    aiContext,
    aiAuth,
    aiAttachmentHandler,
  );

  app.post(
    '/api/ai/respond',
    aiContext,
    aiAuth,
    aiUpload,
    aiHandler,
  );

  app.post(
    '/api/upload',
    express.json(),
    (req, res) =>
      uploadHandler(
        req,
        res,
        (code, id, token) =>
          isRoomMember(redis, code, id, token),
      ),
  );

  app.get('/api/ice', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      iceServers: await iceServers(),
    });
  });

  app.use((_req, res) => {
    res.status(404).json({
      error: 'Endpoint not found.',
    });
  });

  app.use((error, _req, res, next) => {
    console.error(
      '[INFLIX HTTP]',
      error?.name || 'Error',
    );

    if (res.headersSent) {
      return next(error);
    }

    const status =
      error.status >= 400 && error.status < 500
        ? error.status
        : 500;

    res.status(status).json({
      error:
        status === 500
          ? 'Internal server error.'
          : 'Invalid request.',
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);

    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  ready = true;
  startDatabaseHealthMonitor();

  console.log('[INFLIX] Production backend ready', {
    port,
    redis: redis.status,
  });
}

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;

  shuttingDown = true;
  ready = false;
  databaseReady = false;
  clearInterval(databaseHealthTimer);

  console.log('[INFLIX] Shutdown requested:', signal);

  const deadline = setTimeout(() => {
    process.exit(1);
  }, 10_000);

  deadline.unref();

  try {
    await new Promise((resolve) => io.close(resolve));

    if (runtime) {
      await runtime.dispose();
    }

    closeAuthDb();

    clearTimeout(deadline);
    process.exit(exitCode);
  } catch {
    console.error('[INFLIX] Shutdown failed.');
    process.exit(1);
  }
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

start().catch(async (error) => {
  console.error(
    '[INFLIX] Startup failed:',
    error?.name || 'Error',
  );

  await shutdown('startup-failure', 1);
});
