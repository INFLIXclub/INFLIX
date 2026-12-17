import {
  createAiAuth,
  aiRateLimit,
  aiUpload,
  aiHandler,
} from '../../backend/src/ai/routes.js';
import { getServerlessAiContext } from '../../backend/src/ai/serverless.js';

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  try {
    const context = await getServerlessAiContext();
    req.aiSessions = context.sessions;
    req.aiWithSessionLock = (callback) => context.withRoomLock(req.headers['x-inflix-room-code'], callback);
    const aiAuth = createAiAuth(context.verifyRoomMember);
    aiAuth(req, res, (authError) => {
      if (authError) return res.status(500).json({ error: 'Could not verify room access.' });
      aiRateLimit(req, res, (rateLimitError) => {
        if (rateLimitError) return res.status(500).json({ error: 'Could not check AI usage limits.' });
        aiUpload(req, res, (uploadError) => {
          if (uploadError) return res.status(400).json({ error: uploadError.message || 'Invalid upload.' });
          Promise.resolve(aiHandler(req, res)).catch((error) => {
            console.error('[INFLIX AI API]', error);
            if (!res.headersSent) res.status(500).json({ error: 'INFLIX AI is temporarily unavailable. Please try again.' });
          });
        });
      });
    });
  } catch (error) {
    console.error('[INFLIX AI API setup]', error);
    return res.status(503).json({ error: 'INFLIX AI is temporarily unavailable. Please try again.' });
  }
}