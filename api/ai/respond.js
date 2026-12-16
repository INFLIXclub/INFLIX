
import {
  aiAuth,
  aiRateLimit,
  aiUpload,
  aiHandler,
} from '../../backend/src/ai/routes.js';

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
