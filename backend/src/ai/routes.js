
import multer from 'multer';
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
    fields: 3,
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

  try {
    // Image analysis
    if (req.file) {
      const analysis = await analyzeImage({
        imageBuffer: req.file.buffer,
        mimeType: req.file.mimetype,
        question: question || 'What can you tell me about this image?',
        history,
        newImage: req.body.newImage === 'true',
      });

      return res.json({
        answer: analysis.answer,
        analysis,
      });
    }

    // Normal text conversation
    const answer = await chatWithInflix({
      question,
      history,
    });

    return res.json({ answer });

  } catch (error) {
    console.error('INFLIX AI error:', error);

    if (
      error.status === 429 ||
      error.code === 'rate_limit_exceeded'
    ) {
      return res.status(429).json({
        error: 'You have reached the available free-tier AI usage limit. Please try again after your usage limit resets.',
        code: 'AI_USAGE_LIMIT_REACHED',
      });
    }

    return res.status(500).json({
      error: 'INFLIX AI could not process your message. Please try again.',
    });
  }
}
