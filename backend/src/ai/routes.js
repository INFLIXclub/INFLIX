
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { put } from '@vercel/blob';
import { readSessionCookie } from '../auth/cookies.js';
import { getSession } from '../auth/services/sessions.js';
import { consumeRateLimit } from '../auth/services/rateLimit.js';
import { isAllowedAuthOrigin } from '../auth/origin.js';
import { analyzeImage } from './vision.js';
import { normalizeHistory } from './memory.js';
import { chatWithInflix } from './chat.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024,
    files: 1,
    fields: 4,
    fieldSize: 100000,
  },
  fileFilter: (_req, file, callback) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];

    if (!allowed.includes(file.mimetype)) {
      return callback(
        new Error('Only JPEG, PNG and WebP images are supported.')
      );
    }

    callback(null, true);
  },
});

export function createAiAuth(verifyRoomMember) {
  return function aiAuth(req, res, next) {
    if (!isAllowedAuthOrigin(req)) {
      return res.status(403).json({ error: 'Request origin not allowed.' });
    }

    const roomCode = req.headers?.['x-inflix-room-code'];
    const participantId = req.headers?.['x-inflix-participant-id'];
    const participantToken = req.headers?.['x-inflix-participant-token'];

    if (!roomCode || !participantId || !participantToken || !verifyRoomMember) {
      return res.status(401).json({
        error: 'Join an INFLIX room to use INFLIX AI.',
      });
    }

    Promise.resolve()
      .then(() => verifyRoomMember(roomCode, participantId, participantToken))
      .then(async (participant) => {
        if (
          !participant ||
          participant.id !== participantId ||
          typeof participant.name !== 'string'
        ) {
          return res.status(401).json({
            error: 'Your room access has expired. Rejoin the room to use INFLIX AI.',
          });
        }

        const accountToken = readSessionCookie(req.headers?.cookie);
        let user = { id: `guest:${participant.id}` };

        if (accountToken) {
          const session = await getSession(accountToken);

          if (!session) {
            return res.status(401).json({
              error: 'Your session has expired. Please sign in again.',
            });
          }

          user = session.user;
        }

        req.aiUser = user;
        req.aiParticipant = {
          id: participant.id,
          name: participant.name,
        };
        req.aiRoomCode = roomCode;
        next();
      })
      .catch(next);
  };
}
export const aiAuth = createAiAuth();

export async function aiRateLimit(req, res, next) {
  try {
    const result = await consumeRateLimit({
      scope: 'ai-image',
      identifier: req.aiUser.id,
      limit: 20,
      windowSeconds: 60,
    });

    if (!result.allowed) {
      return res.status(429).json({
        error: 'Too many AI requests. Please try again shortly.',
      });
    }

    next();
  } catch (error) {
    next(error);
  }
}

export function aiUpload(req, res, next) {
  upload.single('image')(req, res, (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;

      return res.status(status).json({
        error: error.code === 'LIMIT_FILE_SIZE'
          ? 'Image must be smaller than 8 MB.'
          : error.message,
      });
    }

    next();
  });
}


const sharedRequestLocks = new Map();

async function withSharedRequestLock(roomCode, callback) {
  const previous = sharedRequestLocks.get(roomCode) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  sharedRequestLocks.set(roomCode, current);
  await previous;
  try { return await callback(); }
  finally {
    release();
    if (sharedRequestLocks.get(roomCode) === current) sharedRequestLocks.delete(roomCode);
  }
}

function publicSession(session) {
  return {
    id: session.id,
    roomCode: session.roomCode,
    mode: session.mode,
    version: session.version,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: session.messages.map((message) => ({
      id: message.id,
      role: message.role,
      authorParticipantId: message.authorParticipantId,
      authorName: message.authorName,
      content: message.content,
      attachmentIds: message.attachmentIds || [],
      createdAt: message.createdAt,
    })),
  };
}

export async function aiSessionHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  try {
    const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
    const mode = req.query?.mode === 'private' ? 'private' : 'shared';

    const session = await aiSessions.getOrCreateSession({
      roomCode: req.aiRoomCode,
      mode,
      ...(mode === 'private' ? { participantId: req.aiParticipant.id } : {}),
    });

    return res.json({ session: publicSession(session) });
  } catch (error) {
    console.error('INFLIX AI session error:', error);
    return res.status(500).json({
      error: 'The conversation could not be loaded.',
    });
  }
}

export async function aiHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  let history = [];

  if (req.body?.history) {
    try {
      history = normalizeHistory(JSON.parse(req.body.history));
    } catch {
      return res.status(400).json({
        error: 'Invalid conversation history.',
      });
    }
  }

  const question = typeof req.body?.question === 'string'
    ? req.body.question.trim().slice(0, 4000)
    : '';

  if (!req.file && !question) {
    return res.status(400).json({
      error: 'Please enter a message or upload an image.',
    });
  }

  const mode = req.body?.mode === 'shared' ? 'shared' : 'private';

  if (mode === 'shared') {
    try {
      const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
      const io = req.aiIo || req.app?.locals?.io;
      const run = async () => {
        const session = await aiSessions.getOrCreateSession({ roomCode: req.aiRoomCode, mode: 'shared' });
        const history = normalizeHistory(session.messages.map((message) => ({ role: message.role, content: message.content })));
        let attachmentIds = [];
        let analysis;
        if (req.file) {
          if (!process.env.BLOB_READ_WRITE_TOKEN) {
            const error = new Error('Shared image uploads are not configured. Add BLOB_READ_WRITE_TOKEN to enable them.');
            error.status = 503;
            throw error;
          }
          const extension = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
          const blob = await put(`ai/rooms/${req.aiRoomCode}/${randomUUID()}.${extension}`, req.file.buffer, {
            access: 'public',
            addRandomSuffix: true,
            contentType: req.file.mimetype,
            token: process.env.BLOB_READ_WRITE_TOKEN,
          });
          attachmentIds = [blob.url];
          analysis = await analyzeImage({ imageBuffer: req.file.buffer, mimeType: req.file.mimetype, question: question || 'What can you tell me about this image?', history, newImage: true });
        }
        await aiSessions.appendMessage({
          roomCode: req.aiRoomCode, mode: 'shared',
          authorParticipantId: req.aiParticipant.id, authorName: req.aiParticipant.name,
          role: 'user', content: question || 'What can you tell me about this image?', attachmentIds,
        });
        const answer = analysis?.answer || await chatWithInflix({ question, history });
        await aiSessions.appendMessage({
          roomCode: req.aiRoomCode, mode: 'shared',
          authorParticipantId: req.aiParticipant.id, authorName: 'INFLIX AI',
          role: 'assistant', content: answer,
        });
        const updated = await aiSessions.getSession({ roomCode: req.aiRoomCode, mode: 'shared' });
        return { answer, analysis, session: publicSession(updated) };
      };
      const result = req.aiWithSessionLock
        ? await req.aiWithSessionLock(run)
        : await withSharedRequestLock(req.aiRoomCode, run);
      io?.to(req.aiRoomCode).emit('ai:session', result.session);
      return res.json(result);
    } catch (error) {
      console.error('INFLIX shared AI error:', error);
      if (error.status === 429 || error.code === 'rate_limit_exceeded') {
        return res.status(429).json({
          error: 'You have reached the available free-tier AI usage limit. Please try again after your usage limit resets.',
          code: 'AI_USAGE_LIMIT_REACHED',
        });
      }
      return res.status(error.status || 500).json({ error: error.status === 503 ? error.message : 'INFLIX AI could not process your shared message. Please try again.' });
    }
  }

  try {
    const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
    const participantId = req.aiParticipant.id;

    const run = async () => {
      await aiSessions.getOrCreateSession({
        roomCode: req.aiRoomCode,
        mode: 'private',
        participantId,
      });

      const session = await aiSessions.getSession({
        roomCode: req.aiRoomCode,
        mode: 'private',
        participantId,
      });

      const privateHistory = normalizeHistory(
        session.messages.map(({ role, content }) => ({ role, content })),
      );

      let analysis;
      if (req.file) {
        analysis = await analyzeImage({
          imageBuffer: req.file.buffer,
          mimeType: req.file.mimetype,
          question: question || 'What can you tell me about this image?',
          history: privateHistory,
          newImage: req.body.newImage === 'true',
        });
      }

      const userContent = question || 'What can you tell me about this image?';
      const answer = analysis?.answer || await chatWithInflix({
        question,
        history: privateHistory,
      });

      await aiSessions.appendMessage({
        roomCode: req.aiRoomCode,
        mode: 'private',
        participantId,
        authorParticipantId: participantId,
        authorName: req.aiParticipant.name,
        role: 'user',
        content: userContent,
      });

      await aiSessions.appendMessage({
        roomCode: req.aiRoomCode,
        mode: 'private',
        participantId,
        authorParticipantId: participantId,
        authorName: 'INFLIX AI',
        role: 'assistant',
        content: answer,
      });

      const updated = await aiSessions.getSession({
        roomCode: req.aiRoomCode,
        mode: 'private',
        participantId,
      });

      return { answer, analysis, session: publicSession(updated) };
    };

    const result = req.aiWithSessionLock
      ? await req.aiWithSessionLock(run)
      : await withSharedRequestLock(req.aiRoomCode, run);

    return res.json(result);
  } catch (error) {
    console.error('INFLIX private AI error:', error);

    if (error.status === 429 || error.code === 'rate_limit_exceeded') {
      return res.status(429).json({
        error: 'You have reached the available free-tier AI usage limit. Please try again after your usage limit resets.',
        code: 'AI_USAGE_LIMIT_REACHED',
      });
    }

    return res.status(error.status || 500).json({
      error: 'INFLIX AI could not process your private message. Please try again.',
    });
  }
}