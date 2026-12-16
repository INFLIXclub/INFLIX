
import Redis from 'ioredis';
import { getRoomMember } from '../../backend/src/redisRooms.js';
import {
  createAiAuth,
  aiRateLimit,
  aiUpload,
  aiHandler,
} from '../../backend/src/ai/routes.js';

let redis;

const aiAuth = createAiAuth((roomCode, participantId, participantToken) => {
  redis ??= new Redis(process.env.REDIS_URL || process.env.KV_URL, {
    maxRetriesPerRequest: 1,
  });

  return getRoomMember(redis, roomCode, participantId, participantToken);
});

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const handleError = (error) => {
    if (res.headersSent) return;

    console.error('[INFLIX AI API]', error);

    return res.status(500).json({
      error: 'INFLIX AI is temporarily unavailable. Please try again.',
    });
  };

  aiAuth(req, res, (authError) => {
    if (authError) return handleError(authError);

    aiRateLimit(req, res, (rateLimitError) => {
      if (rateLimitError) return handleError(rateLimitError);

      aiUpload(req, res, (uploadError) => {
        if (uploadError) return handleError(uploadError);

        Promise.resolve(aiHandler(req, res)).catch(handleError);
      });
    });
  });
}
