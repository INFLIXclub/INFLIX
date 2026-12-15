
import multer from 'multer';
import { readSessionCookie } from '../auth/cookies.js';
import { getSession } from '../auth/services/sessions.js';
import { consumeRateLimit } from '../auth/services/rateLimit.js';
import { isAllowedAuthOrigin } from '../auth/origin.js';
import { analyzeImage } from './vision.js';
import { normalizeHistory } from './memory.js';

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

export function aiAuth(req, res, next) {
  if (!isAllowedAuthOrigin(req)) {
    return res.status(403).json({ error: 'Request origin not allowed.' });
  }

  const token = readSessionCookie(req.headers?.cookie);

  if (!token) {
    return res.status(401).json({ error: 'Please sign in to use INFLIX AI.' });
  }

  getSession(token)
    .then((session) => {
      if (!session) {
        return res.status(401).json({
          error: 'Your session has expired. Please sign in again.',
        });
      }

      req.aiUser = session.user;
      next();
    })
    .catch(next);
}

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

  if (!req.file) {
    return res.status(400).json({ error: 'Please upload an image.' });
  }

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

  try {
    const analysis = await analyzeImage({
    imageBuffer: req.file.buffer,
    mimeType: req.file.mimetype,
    question: req.body.question,
    history,
    newImage: req.body.newImage === 'true',
  });

    return res.json({
      answer: analysis.answer,
      analysis,
    });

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
      error: 'INFLIX AI could not analyze this image. Please try again.',
    });
  }

}
