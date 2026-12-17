import multer from 'multer';
import { Readable } from 'node:stream';
import { readSessionCookie } from '../auth/cookies.js';
import { getSession } from '../auth/services/sessions.js';
import { isAllowedAuthOrigin } from '../auth/origin.js';
import { analyzeImage } from './vision.js';
import { normalizeHistory, isRelevantImageContext, selectRelevantImageSequences } from './memory.js';
import { chatWithInflix } from './chat.js';
import {
  shouldResearchEntertainment,
  searchEntertainmentResearch,
} from './research.js';
import { blobResultToBuffer, privateAttachments } from './privateAttachments.js';
import { normalizeAiSources } from './sources.js';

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
      return callback(new Error('Only JPEG, PNG and WebP images are supported.'));
    }
    callback(null, true);
  },
});

function hasValidImageSignature(file) {
  if (!file?.buffer || !Buffer.isBuffer(file.buffer)) return false;
  const { buffer, mimetype } = file;
  if (mimetype === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimetype === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mimetype === 'image/webp') return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

export function createAiAuth(verifyRoomMember) {
  return function aiAuth(req, res, next) {
    if (!isAllowedAuthOrigin(req)) {
      return res.status(403).json({ error: 'Request origin not allowed.' });
    }

    const roomCode = req.headers?.['x-inflix-room-code'];
    const participantId = req.headers?.['x-inflix-participant-id'];
    const participantToken = req.headers?.['x-inflix-participant-token'];
    if (!roomCode || !participantId || !participantToken || !verifyRoomMember) {
      return res.status(401).json({ error: 'Join an INFLIX room to use INFLIX AI.' });
    }

    Promise.resolve()
      .then(() => verifyRoomMember(roomCode, participantId, participantToken))
      .then(async (participant) => {
        if (!participant || participant.id !== participantId || typeof participant.name !== 'string') {
          return res.status(401).json({
            error: 'Your room access has expired. Rejoin the room to use INFLIX AI.',
          });
        }

        const accountToken = readSessionCookie(req.headers?.cookie);
        let user = { id: `guest:${participant.id}` };
        if (accountToken) {
          const session = await getSession(accountToken);
          if (!session) {
            return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
          }
          user = session.user;
        }

        const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
        if (aiSessions?.verifyParticipantIdentity) {
          let identityStatus = await aiSessions.verifyParticipantIdentity({
            roomCode,
            participantId,
            participantToken,
          });
          if (identityStatus === null) {
            await aiSessions.registerParticipant({
              roomCode,
              participantId,
              participantToken,
              existingParticipant: false,
            });
            identityStatus = await aiSessions.verifyParticipantIdentity({
              roomCode,
              participantId,
              participantToken,
            });
          }
          if (identityStatus !== true) {
            return res.status(401).json({ error: 'This room identity could not be verified.' });
          }
        }

        req.aiUser = user;
        req.aiParticipant = { id: participant.id, name: participant.name };
        req.aiRoomCode = roomCode;
        next();
      })
      .catch(next);
  };
}

export const aiAuth = createAiAuth();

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
    if (req.file && !hasValidImageSignature(req.file)) {
      return res.status(400).json({ error: 'The uploaded file does not match a supported image format.' });
    }
    next();
  });
}

function publicSession(session, visibleAfterSequence = -1) {
  return {
    id: session.id,
    roomCode: session.roomCode,
    mode: session.mode,
    version: session.version,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: session.messages
      .filter((message) => (message.sequence ?? 0) > visibleAfterSequence)
      .map((message) => ({
        id: message.id,
        sequence: message.sequence,
        role: message.role,
        authorParticipantId: message.authorParticipantId,
        authorName: message.authorName,
        content: message.content,
        attachmentIds: message.attachmentIds || [],
        ...(message.analysis ? { analysis: message.analysis } : {}),
        ...(message.role === 'assistant' && normalizeAiSources(message.sources).length ? { sources: normalizeAiSources(message.sources) } : {}),
        createdAt: message.createdAt,
      })),
  };
}

async function ensureParticipantCursor(aiSessions, roomCode, participantId) {
  let cursor = await aiSessions.getParticipantVisibilityVersion({ roomCode, participantId });
  if (cursor === null || cursor === undefined) {
    // Fail closed for participants whose join boundary is missing. Room join
    // normally registers this before the member can call the AI endpoints.
    cursor = await aiSessions.registerParticipant({
      roomCode,
      participantId,
      existingParticipant: false,
    });
  }
  return cursor;
}

async function getSessionForParticipant(req, mode) {
  const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
  if (!aiSessions) throw new Error('AI session storage is unavailable.');

  const session = await aiSessions.getOrCreateSession({
    roomCode: req.aiRoomCode,
    mode,
    ...(mode === 'private' ? { participantId: req.aiParticipant.id } : {}),
  });

  if (mode === 'private') return { aiSessions, session, cursor: -1 };
  const cursor = await ensureParticipantCursor(aiSessions, req.aiRoomCode, req.aiParticipant.id);
  return { aiSessions, session, cursor };
}

export async function aiSessionHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const mode = req.query?.mode === 'private' ? 'private' : 'shared';
    const { session, cursor } = await getSessionForParticipant(req, mode);
    return res.json({ session: publicSession(session, cursor) });
  } catch (error) {
    console.error('INFLIX AI session error:', error);
    return res.status(error.status || 500).json({ error: 'The conversation could not be loaded.' });
  }
}

function historyFromSession(session, question = '') {
  return normalizeHistory(session.messages.map((message) => {
    const analysis = message.analysis;
    const visualContext = analysis
      ? [
          analysis.description,
          ...(analysis.objects || []),
          ...(analysis.visibleText || []),
          ...(analysis.facts || []),
          ...(analysis.metadata || []).map((item) =>
            item && typeof item.label === 'string' && typeof item.value === 'string'
              ? `${item.label}: ${item.value}`
              : '',
          ),
        ]
        .filter(Boolean)
        .join('\n')
      : '';
    const includeVisualContext = visualContext && isRelevantImageContext(question, visualContext);
    return {
      role: message.role,
      content: [message.content, includeVisualContext ? visualContext : ''].filter(Boolean).join('\n\n'),
    };
  }));
}

async function loadRecentImages({ session, mode, roomCode, participantId, visibleAfterSequence = -1, excludeAttachmentId = null, limit = 3, includeSequences = null }) {
  const references = [];
  const allowedSequences = includeSequences === null ? null : new Set(includeSequences);
  for (const message of session.messages) {
    if ((message.sequence ?? 0) <= visibleAfterSequence) continue;
    if (allowedSequences && !allowedSequences.has(message.sequence)) continue;
    for (const attachmentId of message.attachmentIds || []) {
      if (attachmentId === excludeAttachmentId) continue;
      references.push({ attachmentId, sequence: message.sequence ?? 0 });
    }
  }

  const recent = references.slice(-limit);
  const images = [];
  for (const reference of recent) {
    if (/^https:\/\//i.test(reference.attachmentId)) {
      const legacyUrl = new URL(reference.attachmentId);
      if (!legacyUrl.hostname.endsWith('.blob.vercel-storage.com') || !legacyUrl.pathname.includes(`/ai/rooms/${roomCode}/`)) {
        throw new Error('A legacy AI image reference is invalid.');
      }
      const response = await fetch(legacyUrl, { redirect: 'error' });
      if (!response.ok) throw new Error('A previously uploaded AI image is unavailable.');
      const mimeType = response.headers.get('content-type') || 'image/jpeg';
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
        throw new Error('A previously uploaded AI image has an unsupported format.');
      }
      const legacyBuffer = Buffer.from(await response.arrayBuffer());
      if (legacyBuffer.length > 8 * 1024 * 1024) {
        throw new Error('A previously uploaded AI image exceeds the supported size.');
      }
      images.push({ buffer: legacyBuffer, mimeType, attachmentId: reference.attachmentId });
      continue;
    }
    const stored = await privateAttachments.retrieve({
      roomCode,
      mode,
      participantId: mode === 'private' ? participantId : null,
      attachmentId: reference.attachmentId,
    });
    const buffer = await blobResultToBuffer(stored);
    images.push({ buffer, mimeType: stored.blob?.contentType || 'image/jpeg', attachmentId: reference.attachmentId });
  }
  return images;
}

async function broadcastSharedSession(io, aiSessions, roomCode, session) {
  if (!io?.in) return;
  try {
    const sockets = await io.in(roomCode).fetchSockets();
    await Promise.all(sockets.map(async (socket) => {
      const participantId = socket.data?.personId || socket.data?.participantId;
      if (!participantId) return;
      const cursor = await aiSessions.getParticipantVisibilityVersion({ roomCode, participantId });
      if (cursor === null || cursor === undefined) return;
      socket.emit('ai:session', publicSession(session, cursor));
    }));
  } catch (error) {
    console.error('Could not broadcast participant-filtered AI session:', error);
  }
}

export async function aiHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 4000) : '';
  const mode = req.body?.mode === 'shared' ? 'shared' : 'private';
  const cleanQuestion = question || (req.file ? 'Describe and analyze this image in detail.' : '');

  if (!req.file && !cleanQuestion) {
    return res.status(400).json({ error: 'Please enter a message or upload an image.' });
  }

  const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
  if (!aiSessions) return res.status(503).json({ error: 'AI conversation storage is unavailable.' });

  const participantId = req.aiParticipant.id;
  const roomCode = req.aiRoomCode;
  let prepared;
  try {
    // Establish a participant's shared-history boundary before taking the room
    // turn lock; registerParticipant itself takes that same lock.
    prepared = await getSessionForParticipant(req, mode);
  } catch (error) {
    console.error('INFLIX AI session preparation failed:', error);
    return res.status(error.status || 503).json({ error: 'The AI conversation could not be prepared.' });
  }
  const run = async () => {
    let uploadedAttachment = null;
    let userMessageSaved = false;
    try {
      const session = await aiSessions.getSession({
        roomCode,
        mode,
        ...(mode === 'private' ? { participantId } : {}),
      }) || prepared.session;
      const cursor = mode === 'shared' ? prepared.cursor : -1;
      const visibleMessages = mode === 'shared'
        ? { ...session, messages: session.messages.filter((message) => (message.sequence ?? 0) > cursor) }
        : session;
      const history = historyFromSession(visibleMessages, cleanQuestion);
      let analysis = null;
      let answer;
      let sources = [];

      if (req.file) {
        const relevantImageSequences = selectRelevantImageSequences(
          cleanQuestion,
          visibleMessages.messages,
        );
        const previousImages = relevantImageSequences.length
          ? await loadRecentImages({
              session: visibleMessages,
              mode,
              roomCode,
              participantId,
              visibleAfterSequence: mode === 'shared' ? cursor : -1,
              limit: 2,
              includeSequences: relevantImageSequences,
            })
          : [];
        uploadedAttachment = await privateAttachments.upload({
          roomCode,
          mode,
          participantId: mode === 'private' ? participantId : null,
          buffer: req.file.buffer,
          mimeType: req.file.mimetype,
        });
        analysis = await analyzeImage({
          imageBuffer: req.file.buffer,
          mimeType: req.file.mimetype,
          question: cleanQuestion,
          history,
          contextImages: previousImages,
          newImage: true,
        });
        answer = analysis.answer;
      } else {
        const relevantImageSequences = selectRelevantImageSequences(
          cleanQuestion,
          visibleMessages.messages,
        );
        const images = relevantImageSequences.length
          ? await loadRecentImages({
              session: visibleMessages,
              mode,
              roomCode,
              participantId,
              visibleAfterSequence: mode === 'shared' ? cursor : -1,
              limit: 3,
              includeSequences: relevantImageSequences,
            })
          : [];
        const researchResults = shouldResearchEntertainment(cleanQuestion)
          ? await searchEntertainmentResearch(cleanQuestion)
          : [];
        sources = normalizeAiSources(researchResults);

        answer = await chatWithInflix({
          question: cleanQuestion,
          history,
          images,
          researchResults,
        });
      }

      const turn = {
        roomCode,
        mode,
        ...(mode === 'private' ? { participantId } : {}),
        userMessage: {
          authorParticipantId: participantId,
          authorName: req.aiParticipant.name,
          role: 'user',
          content: cleanQuestion,
          attachmentIds: uploadedAttachment ? [uploadedAttachment.id] : [],
        },
        assistantMessage: {
          authorParticipantId: participantId,
          authorName: 'INFLIX AI',
          role: 'assistant',
          content: answer,
          analysis,
          sources,
        },
      };
      if (aiSessions.appendTurn) {
        await aiSessions.appendTurn(turn);
      } else {
        await aiSessions.appendMessage({ ...turn, ...turn.userMessage });
        await aiSessions.appendMessage({ ...turn, ...turn.assistantMessage });
      }
      userMessageSaved = true;

      const updated = await aiSessions.getSession({
        roomCode,
        mode,
        ...(mode === 'private' ? { participantId } : {}),
      });
      const responseSession = mode === 'shared' ? publicSession(updated, cursor) : publicSession(updated);
      return { answer, analysis, sources, session: responseSession, rawSession: updated };
    } catch (error) {
      if (uploadedAttachment && !userMessageSaved) {
        try {
          await privateAttachments.remove({
            roomCode,
            mode,
            participantId: mode === 'private' ? participantId : null,
            attachmentId: uploadedAttachment.id,
          });
        } catch (cleanupError) {
          console.error('Could not remove an unreferenced AI image:', cleanupError);
        }
      }
      throw error;
    }
  };

  try {
    const result = mode === 'shared'
      ? await (req.aiWithSessionLock
        ? req.aiWithSessionLock(run)
        : aiSessions.withRoomLock
          ? aiSessions.withRoomLock(roomCode, run)
          : run())
      : await (aiSessions.withSessionLock
        ? aiSessions.withSessionLock({ roomCode, mode: 'private', participantId }, run)
        : run());

    if (mode === 'shared') {
      await broadcastSharedSession(req.aiIo || req.app?.locals?.io, aiSessions, roomCode, result.rawSession);
    }
    return res.json({ answer: result.answer, analysis: result.analysis, session: result.session });
  } catch (error) {
    console.error(`INFLIX ${mode} AI error:`, error);
    if (error.status === 429 || error.code === 'rate_limit_exceeded') {
      return res.status(429).json({
        error: 'The AI provider has temporarily limited requests. Please try again shortly.',
        code: 'AI_USAGE_LIMIT_REACHED',
      });
    }
    return res.status(error.status || 500).json({
      error: error.status === 503
        ? error.message
        : 'INFLIX AI could not process your message. Please try again.',
    });
  }
}

export async function aiAttachmentHandler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const mode = req.query?.mode === 'shared' ? 'shared' : 'private';
    const attachmentId = req.query?.id;
    const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
    if (!aiSessions || typeof attachmentId !== 'string') {
      return res.status(404).json({ error: 'Image not found.' });
    }

    const session = await aiSessions.getSession({
      roomCode: req.aiRoomCode,
      mode,
      ...(mode === 'private' ? { participantId: req.aiParticipant.id } : {}),
    });
    if (!session) return res.status(404).json({ error: 'Image not found.' });

    let visibleAfterSequence = -1;
    if (mode === 'shared') {
      visibleAfterSequence = await ensureParticipantCursor(aiSessions, req.aiRoomCode, req.aiParticipant.id);
    }
    const authorized = session.messages.some((message) =>
      (message.sequence ?? 0) > visibleAfterSequence &&
      (message.attachmentIds || []).includes(attachmentId),
    );
    if (!authorized) return res.status(404).json({ error: 'Image not found.' });

    if (/^https:\/\//i.test(attachmentId)) {
      if (mode !== 'shared') return res.status(404).json({ error: 'Image not found.' });
      const legacyUrl = new URL(attachmentId);
      if (!legacyUrl.hostname.endsWith('.blob.vercel-storage.com') || !legacyUrl.pathname.includes(`/ai/rooms/${req.aiRoomCode}/`)) {
        return res.status(404).json({ error: 'Image not found.' });
      }
      const legacyResponse = await fetch(legacyUrl, { redirect: 'error' });
      const contentType = legacyResponse.headers.get('content-type') || '';
      if (!legacyResponse.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
        return res.status(404).json({ error: 'Image not found.' });
      }
      const contentLength = Number(legacyResponse.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > 8 * 1024 * 1024) {
        return res.status(404).json({ error: 'Image not found.' });
      }
      res.setHeader('Content-Type', contentType);
      return Readable.fromWeb(legacyResponse.body).pipe(res);
    }

    const result = await privateAttachments.retrieve({
      roomCode: req.aiRoomCode,
      mode,
      participantId: mode === 'private' ? req.aiParticipant.id : null,
      attachmentId,
    });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return res.status(404).json({ error: 'Image not found.' });
    }

    res.setHeader('Content-Type', result.blob?.contentType || 'application/octet-stream');
    if (Number.isInteger(result.blob?.size)) res.setHeader('Content-Length', String(result.blob.size));
    return Readable.fromWeb(result.stream).pipe(res);
  } catch (error) {
    console.error('INFLIX AI attachment error:', error);
    return res.status(error.status || 404).json({ error: 'Image not found.' });
  }
}
