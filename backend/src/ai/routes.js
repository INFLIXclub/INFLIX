import {
  normalizeSuggestedQuestions,
} from './suggestions.js';

import { createStreamTransport } from './streamTransport.js';
import { throwIfCancelled, traceTurn, metric, failureKind } from './telemetry.js';
import multer from 'multer';
import { Readable } from 'node:stream';
import { readSessionCookie } from '../auth/cookies.js';
import { getSession } from '../auth/services/sessions.js';
import { isAllowedAuthOrigin } from '../auth/origin.js';
import { analyzeImage, referencesEarlierUpload } from './vision.js';
import { normalizeHistory, isRelevantImageContext, selectRelevantImageSequences } from './memory.js';
import { chatWithInflix } from './chat.js';
import {
  resolveEntertainmentResearchQuestion,
  shouldResearchEntertainment,
  classifyEntertainmentResearch,
  researchEntertainmentOutcome,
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
      return res.status(401).json({ error: 'Join an INFLIX room to use IZO.' });
    }

    Promise.resolve()
      .then(() => verifyRoomMember(roomCode, participantId, participantToken))
      .then(async (participant) => {
        if (!participant || participant.id !== participantId || typeof participant.name !== 'string') {
          return res.status(401).json({
            error: 'Your room access has expired. Rejoin the room to use IZO.',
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
        ...(message.requestId ? { requestId: message.requestId } : {}),
        sequence: message.sequence,
        role: message.role,
        authorParticipantId: message.authorParticipantId,
        authorName: message.authorName,
        content: message.content,
        attachmentIds: message.attachmentIds || [],
        ...(message.analysis ? { analysis: message.analysis } : {}),
        ...(message.role === 'assistant' && normalizeAiSources(message.sources).length ? { sources: normalizeAiSources(message.sources) } : {}),
        ...(message.role === 'assistant' &&
            normalizeSuggestedQuestions(message.suggestedQuestions).length
          ? {
              suggestedQuestions:
                normalizeSuggestedQuestions(message.suggestedQuestions),
            }
          : {}),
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

async function readConversation(aiSessions, roomCode, mode, participantId, knownRevision) {
  const scope = { roomCode, mode, ...(mode === 'private' ? { participantId } : {}) };
  return await aiSessions.getSession({ ...scope, knownRevision }) || aiSessions.getOrCreateSession(scope);
}

export async function aiSessionHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const mode = req.query?.mode === 'private' ? 'private' : 'shared';
    const aiSessions = req.aiSessions || req.app?.locals?.aiSessions;
    if (!aiSessions) return res.status(503).json({ error: 'AI conversation storage is unavailable.' });
    const room = req.aiRoomCode;
    const participant = req.aiParticipant.id;
    const cursor = mode === 'shared' ? await ensureParticipantCursor(aiSessions, room, participant) : -1;
    const known = req.headers?.['x-izo-revision'];
    const prefix = cursor + ':';
    const session = await readConversation(aiSessions, room, mode, participant,
      typeof known === 'string' && known.startsWith(prefix) ? known.slice(prefix.length) : undefined);
    if (session.unchanged) return res.json({ unchanged: true });
    const revision = prefix + session.id + ':' + session.version;
    if (known === revision) return res.json({ unchanged: true });
    return res.json({ session: publicSession(session, cursor), revision });
  } catch (error) {
    console.error('INFLIX AI session error:', error);
    return res.status(error.status || 500).json({ error: 'The conversation could not be loaded.' });
  }
}

export function researchHistoryFromSession(session, participantId) {
  if (!participantId || !Array.isArray(session?.messages)) {
    return [];
  }

  const history = [];

  for (const message of session.messages.slice(-8).reverse()) {
    if (message?.role !== 'user') continue;

    // Never inherit another participant's research context.
    if (message.authorParticipantId !== participantId) break;

    // Do not derive external search context from image turns.
    if (message.analysis || message.attachmentIds?.length) break;

    if (typeof message.content !== 'string' ||
        !message.content.trim()) break;

    history.unshift({
      role: 'user',
      content: message.content,
    });
  }

  return history;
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

const quotaApology = 'Sorry, I hit my limit. Our founder’s got blockbuster dreams and an indie API budget. 😅';

export function aiHandler(req, res) {
  return traceTurn(req, res, handleTurn);
}

async function handleTurn(req, res) {
  const requestId = req.body?.requestId;
  if (requestId !== undefined && (typeof requestId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(requestId))) {
    return res.status(400).json({ error: 'Invalid IZO request identifier.' });
  }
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
  let cursor = -1;
  try {
    throwIfCancelled();
    // Establish a participant's shared-history boundary before taking the room
    // turn lock; registerParticipant itself takes that same lock.
    if (mode === 'shared') cursor = await ensureParticipantCursor(aiSessions, roomCode, participantId);
  } catch (error) {
    if (res.destroyed || error.code === 'request_cancelled') return;
    metric('session_failure', { reason: failureKind(error) });
    return res.status(error.status || 503).json({ error: 'The AI conversation could not be prepared.' });
  }
  const wantsStream =
    !req.file &&
    String(req.headers?.accept || '')
      .split(',')
      .some(value =>
        value.trim().split(';')[0] === 'text/event-stream'
      );

  const transport = wantsStream
    ? createStreamTransport(res)
    : null;

  const waitingSince = Date.now();
  let acquired = false;
  let stage = 'session';
  const run = async () => {
    acquired = true;
    metric('lock', { waitMs: Date.now() - waitingSince, acquired });
    let uploadedAttachment = null;
    let userMessageSaved = false;
    try {
      throwIfCancelled();

      const session = await readConversation(aiSessions, roomCode, mode, participantId);
      throwIfCancelled();
      const visibleMessages = mode === 'shared'
        ? { ...session, messages: session.messages.filter((message) => (message.sequence ?? 0) > cursor) }
        : session;
      // Check after acquiring the session lock so concurrent retries see the committed turn.
      if (requestId) {
        const index = visibleMessages.messages.findIndex(message => message.role === 'user' &&
          message.authorParticipantId === participantId && message.requestId === requestId);
        if (index >= 0) {
          const saved = visibleMessages.messages[index + 1];
          if (saved?.role !== 'assistant' || !saved.content?.trim() ||
              (saved.requestId && saved.requestId !== requestId) ||
              saved.authorParticipantId !== participantId) throw Object.assign(new Error('Incomplete turn'), { status: 409 });
          metric('replay', { status: 200 });
          return { answer: saved.content, analysis: saved.analysis, session: publicSession(session, cursor), rawSession: session };
        }
      }
      const history = historyFromSession(visibleMessages, cleanQuestion);
      metric('context', { historyMessages: history.length, upload: !!req.file });
      let analysis = null;
      let answer;
      let sources = [];
      let suggestedQuestions = [];

      if (req.file) {
        const relevantImageSequences = referencesEarlierUpload(cleanQuestion) ? selectRelevantImageSequences(
          cleanQuestion,
          visibleMessages.messages,
        ) : [];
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
        throwIfCancelled();
        stage = 'upload';
        uploadedAttachment = await privateAttachments.upload({
          roomCode,
          mode,
          participantId: mode === 'private' ? participantId : null,
          buffer: req.file.buffer,
          mimeType: req.file.mimetype,
        });
        throwIfCancelled();
        stage = 'vision';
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
        throwIfCancelled();

        const researchQuestion = resolveEntertainmentResearchQuestion(
          cleanQuestion,
          researchHistoryFromSession(
            visibleMessages,
            participantId,
          ),
        );

        let researchOutcome;

        if (!shouldResearchEntertainment(researchQuestion)) {
          researchOutcome = {
            intent: 'none',
            status: 'not_required',
            results: [],
          };
        } else if (req.aiSearchEntertainment) {
          // Preserve existing test injection compatibility.
          const injectedResults = await req.aiSearchEntertainment(
            researchQuestion,
          );

          const validResults = Array.isArray(injectedResults)
            ? injectedResults
            : [];

          researchOutcome = {
            intent: classifyEntertainmentResearch(researchQuestion),
            status: normalizeAiSources(validResults).length
              ? 'success'
              : 'no_evidence',
            results: validResults,
          };
        } else {
          researchOutcome = await researchEntertainmentOutcome(
            researchQuestion,
          );
        }

        throwIfCancelled();

        const researchResults = researchOutcome.results;

        const deliverySources =
          researchOutcome.intent === 'link' &&
          researchResults.length === 0 &&
          researchOutcome.fallbackLink
            ? [researchOutcome.fallbackLink]
            : researchResults;

        sources = normalizeAiSources(deliverySources);

        if (researchOutcome.intent === 'link') {
          metric('link_delivery', {
            status: researchOutcome.status,
            retrievedCount: researchResults.length,
            fallbackUsed: Boolean(
              researchResults.length === 0 &&
              researchOutcome.fallbackLink
            ),
            deliveredCount: sources.length,
          });
        }

        const respond = req.aiChatWithInflix || chatWithInflix;
        answer = await respond({
          question: cleanQuestion,
          researchQuestion,
          history,
          images,
          researchResults,
          researchOutcome,
          onSuggestedQuestions: questions => {
            suggestedQuestions =
              normalizeSuggestedQuestions(questions);

            metric('suggestion_callback', {
              count: suggestedQuestions.length,
            });
          },
          ...(transport ? {
            onDelta: delta => transport.send('delta', {
              content: delta,
            }),
          } : {}),
        });
      }

      throwIfCancelled();

      // Once persistence begins, finish the atomic turn even if the
      // client disconnects. Request-ID recovery can retrieve it later.
      stage = 'save';
      const turn = {
        roomCode,
        mode,
        ...(mode === 'private' ? { participantId } : {}),
        userMessage: {
          requestId,
          authorParticipantId: participantId,
          authorName: req.aiParticipant.name,
          role: 'user',
          content: cleanQuestion,
          attachmentIds: uploadedAttachment ? [uploadedAttachment.id] : [],
        },
        assistantMessage: {
          requestId,
          authorParticipantId: participantId,
          authorName: 'IZO',
          role: 'assistant',
          content: answer,
          analysis,
          sources,
          suggestedQuestions,
        },
      };
      let saved;
      if (aiSessions.appendTurn) {
        saved = await aiSessions.appendTurn(turn);
      } else {
        await aiSessions.appendMessage({ ...turn, ...turn.userMessage });
        await aiSessions.appendMessage({ ...turn, ...turn.assistantMessage });
      }
      userMessageSaved = true;

      const updated = saved?.session ?? await aiSessions.getSession({
        roomCode,
        mode,
        ...(mode === 'private' ? { participantId } : {}),
      });
      const responseSession = mode === 'shared' ? publicSession(updated, cursor) : publicSession(updated);
      const savedAssistant = updated.messages.find(
        message =>
          message.role === 'assistant' &&
          message.requestId === requestId
      );

      const publicAssistant = responseSession.messages.find(
        message =>
          message.role === 'assistant' &&
          message.requestId === requestId
      );

      metric('suggestion_delivery', {
        generatedCount: suggestedQuestions.length,
        storedCount: normalizeSuggestedQuestions(
          savedAssistant?.suggestedQuestions
        ).length,
        publicCount: normalizeSuggestedQuestions(
          publicAssistant?.suggestedQuestions
        ).length,
      });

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
          metric('cleanup_failure', { reason: failureKind(cleanupError) });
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
    if (res.destroyed) return;

    const response = {
      answer: result.answer,
      analysis: result.analysis,
      session: result.session,
    };

    if (transport) {
      await transport.send('done', response);
      transport.end();
      return;
    }

    return res.json(response);
  } catch (error) {
    if (!acquired) metric('lock', { waitMs: Date.now() - waitingSince, acquired });
    if (error.code === 'request_cancelled' || res.destroyed) {
      metric('cancelled', { stage, acquired });
      return;
    }

    metric('failure', { reason: failureKind(error), stage });

    if (transport?.started) {
      try {
        await transport.send('error', {
          error: 'IZO could not finish the response. Please retry.',
          code: 'AI_STREAM_INTERRUPTED',
          retryable: true,
        });
      } finally {
        transport.end();
      }
      return;
    }
    if (error.status === 409) {
      return res.status(409).json({ error: 'This conversation is busy. Please retry in a moment.' });
    }
    if (error.status === 429 || error.code === 'rate_limit_exceeded') {
      const wait = Number.isFinite(error.retryAfter) && error.retryAfter > 0 ? Math.ceil(error.retryAfter) : 60;
      if (wait) res.setHeader('Retry-After', String(wait));
      return res.status(429).json({
        error: quotaApology + ' Try again in about ' +
          (wait < 60 ? wait + (wait === 1 ? ' second.' : ' seconds.') : Math.ceil(wait / 60) + ' min.'),
        code: 'AI_USAGE_LIMIT_REACHED',
      });
    }
    if (req.file) {
      if (stage === 'upload') return res.status(503).json({error: 'IZO could not store the image. Retry the upload in a moment.'});
      if (stage === 'save') return res.status(503).json({error: 'IZO could not confirm the saved analysis. Retry this message to check it.'});
      if (stage === 'vision') {
        const timeout = [408, 504].includes(error.status) || failureKind(error) === 'timeout';
        const message = timeout && error.hitQuota
          ? quotaApology + ' My backup timed out too. Give me a minute and try again.'
          : timeout ? 'Sorry, I timed out looking at that shot. Give me another take? 🎬 Tap Retry.'
          : error.declined ? 'IZO could not answer that image request. Try asking about visible details.'
          : error.code === 'invalid_structure' ? 'The image analysis was incomplete. Retry this image.'
          : error.invalidImage ? error.message
          : "IZO's daily vision limit is over. Bro's blind for today. Catch him tomorrow! 💀";
        return res.status(timeout ? 504 : error.invalidImage ? error.status : error.declined ? 400 : 502).json({error: message});
      }
    }
    return res.status(error.status || 500).json({
      error: error.status === 503
        ? "Yo! IZO's officially dead. Bro's done for today. Catch him tomorrow! 💀"
        : 'IZO could not process your message. Please try again.',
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
