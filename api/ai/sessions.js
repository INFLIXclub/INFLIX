import { createAiAuth, aiSessionHandler } from '../../backend/src/ai/routes.js';
import { getServerlessAiContext } from '../../backend/src/ai/serverless.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  try {
    const context = await getServerlessAiContext();
    req.aiSessions = context.sessions;
    const aiAuth = createAiAuth(context.verifyRoomMember);
    aiAuth(req, res, (authError) => {
      if (authError) return res.status(500).json({ error: 'Could not verify room access.' });
      Promise.resolve(aiSessionHandler(req, res)).catch((error) => {
        console.error('[INFLIX AI SESSION API]', error);
        if (!res.headersSent) res.status(500).json({ error: 'Could not load the shared conversation.' });
      });
    });
  } catch (error) {
    console.error('[INFLIX AI SESSION API setup]', error);
    return res.status(503).json({ error: 'Shared AI is temporarily unavailable.' });
  }
}