
import { randomUUID } from 'node:crypto';
import { getAuthDb, ensureAuthSchema } from './auth/db.js';
import { sendFeedbackEmail } from './auth/services/email.js';

const RATE_LIMIT = 5;
const WINDOW_MS = 10 * 60 * 1000;
const feedbackHits = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const record = feedbackHits.get(ip);

  if (!record || now - record.startedAt >= WINDOW_MS) {
    feedbackHits.set(ip, { startedAt: now, count: 1 });
    return false;
  }

  record.count += 1;
  return record.count > RATE_LIMIT;
}

// Periodically remove expired rate-limit records.
const cleanup = setInterval(() => {
  const now = Date.now();

  for (const [ip, record] of feedbackHits) {
    if (now - record.startedAt >= WINDOW_MS) {
      feedbackHits.delete(ip);
    }
  }
}, WINDOW_MS);

cleanup.unref();

export async function feedbackHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (isRateLimited(req.ip)) {
      return res.status(429).json({
        error: 'Too many submissions. Please try again later.',
      });
    }

    const { category, message, email } = req.body ?? {};

    const allowedCategories = ['bug', 'feature', 'other'];

    if (!allowedCategories.includes(category)) {
      return res.status(400).json({
        error: 'Please select a valid feedback category.',
      });
    }

    if (
      typeof message !== 'string' ||
      message.trim().length < 5 ||
      message.trim().length > 2000
    ) {
      return res.status(400).json({
        error: 'Feedback must contain between 5 and 2000 characters.',
      });
    }

if (email !== null && email !== undefined) {
  if (
    typeof email !== 'string' ||
    (
      email.trim() !== '' &&
      (
        email.trim().length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      )
    )
  ) {
    return res.status(400).json({
      error: 'Please provide a valid email address.',
    });
  }
}

    await ensureAuthSchema();

    const db = getAuthDb();
    const now = Math.floor(Date.now() / 1000);

    await db.execute({
      sql: `
        INSERT INTO feedback (
          id,
          category,
          message,
          email,
          created_at
        )
        VALUES (?, ?, ?, ?, ?)
      `,
      args: [
        randomUUID(),
        category,
        message.trim(),
        email?.trim() || null,
        now,
      ],
    });

    // Send notification without failing the feedback submission.
    try {
      await sendFeedbackEmail({
        category,
        message: message.trim(),
        email: email?.trim() || null,
        createdAt: now,
      });
    } catch (emailError) {
      console.error('Feedback email notification failed:', emailError);
    }

    return res.status(201).json({
      success: true,
      message: 'Feedback received. Thank you!',
    });
  } catch (error) {
    console.error('Feedback submission failed:', error);

    return res.status(500).json({
      error: 'Could not submit feedback. Please try again later.',
    });
  }
}
