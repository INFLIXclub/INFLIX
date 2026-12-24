import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { withRedisAiLock, withRedisAiRoomLock } from './redisLock.js';
import { normalizeAiSources } from './sources.js';
import { normalizeSuggestedQuestions } from './suggestions.js';

const PREFIX = 'inflix:ai:v1';
const DEFAULT_TTL_SECONDS = 6 * 60 * 60;
const DEFAULT_MAX_MESSAGES = null;
const roomCodePattern = /^[A-Z2-9]{6}$/;
const participantIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateRoomCode(roomCode) {
  if (typeof roomCode !== 'string' || !roomCodePattern.test(roomCode)) throw new Error('Invalid room code.');
}
function validateParticipantId(participantId) {
  if (typeof participantId !== 'string' || !participantIdPattern.test(participantId)) throw new Error('Invalid participant ID.');
}
function sessionKey(roomCode, mode, participantId) {
  validateRoomCode(roomCode);
  if (mode === 'shared') return `${PREFIX}:room:${roomCode}:shared`;
  if (mode === 'private') {
    validateParticipantId(participantId);
    return `${PREFIX}:room:${roomCode}:private:${participantId}`;
  }
  throw new Error('Invalid AI session mode.');
}
function messageListKey(key) { return `${key}:messages`; }
function indexKey(roomCode) { validateRoomCode(roomCode); return `${PREFIX}:room:${roomCode}:index`; }
function visibilityKey(roomCode) { validateRoomCode(roomCode); return `${PREFIX}:room:${roomCode}:visibility`; }
function identityKey(roomCode) { validateRoomCode(roomCode); return `${PREFIX}:room:${roomCode}:identity`; }
function hashParticipantToken(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 128) throw new Error('Invalid participant token.');
  return createHash('sha256').update(token).digest('hex');
}
function safeHashEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  try { return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex')); } catch { return false; }
}
function normalizeMessages(messages) {
  let sequence = 0;
  for (const message of messages) {
    if (!Number.isInteger(message.sequence) || message.sequence < 1) message.sequence = ++sequence;
    else sequence = Math.max(sequence, message.sequence);
  }
  return messages;
}
function parseMetadata(value) {
  if (!value) return null;
  let session;
  try { session = JSON.parse(value); } catch { throw new Error('Stored AI session data is invalid.'); }
  if (!session || typeof session !== 'object') throw new Error('Stored AI session data is invalid.');
  session.schemaVersion = 3;
  return session;
}

export function createAiSessionStore(redis, {
  ttlSeconds = DEFAULT_TTL_SECONDS,
  maxMessages = DEFAULT_MAX_MESSAGES,
  getRoomTtlSeconds = null,
} = {}) {
  if (!redis || typeof redis.get !== 'function' || typeof redis.set !== 'function' || typeof redis.lrange !== 'function') {
    throw new Error('A Redis client with list support is required.');
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1) throw new Error('AI session TTL must be a positive integer.');
  if (maxMessages !== null && (!Number.isInteger(maxMessages) || maxMessages < 1)) throw new Error('AI session message limit must be null or a positive integer.');

  async function getEffectiveTtl(roomCode) {
    if (!getRoomTtlSeconds) return ttlSeconds;
    const remaining = await getRoomTtlSeconds(roomCode);
    if (!Number.isInteger(remaining) || remaining < 1) {
      const error = new Error('The INFLIX room has expired.');
      error.status = 410;
      throw error;
    }
    return Math.max(1, remaining);
  }

  async function readSessionByKey(key, knownRevision) {
    const session = parseMetadata(await redis.get(key));
    if (!session) return null;
    // The authenticated route has already selected the participant's session key.
    if (knownRevision === session.id + ':' + session.version && session.schemaVersion === 3) {
      return { unchanged: true };
    }
    // Read legacy inline messages during migration. New writes move them to a
    // Redis List so each turn does not rewrite an ever-growing JSON document.
    const inline = Array.isArray(session.messages) ? session.messages : null;
    let messages;
    if (inline && inline.length) messages = inline;
    else {
      const rows = await redis.lrange(messageListKey(key), 0, -1);
      messages = rows.map((row) => JSON.parse(row));
    }
    session.messages = normalizeMessages(messages);
    session.version = Math.max(Number(session.version) || 0, session.messages.at(-1)?.sequence || 0);
    return session;
  }

  async function getSession({ roomCode, mode, participantId, knownRevision }) {
    return readSessionByKey(sessionKey(roomCode, mode, participantId), knownRevision);
  }

  async function getOrCreateSession({ roomCode, mode, participantId }) {
    const key = sessionKey(roomCode, mode, participantId);
    const effectiveTtl = await getEffectiveTtl(roomCode);
    const now = Date.now();
    const session = {
      schemaVersion: 3,
      id: randomUUID(), roomCode, mode,
      ownerParticipantId: mode === 'private' ? participantId : null,
      createdAt: now, updatedAt: now,
      expiresAt: now + effectiveTtl * 1000,
      version: 0,
    };
    await redis.sadd(indexKey(roomCode), key);
    await redis.expire(indexKey(roomCode), effectiveTtl);
    const created = await redis.set(key, JSON.stringify(session), 'EX', effectiveTtl, 'NX');
    if (created === 'OK') return { ...session, messages: [] };
    const existing = await readSessionByKey(key);
    if (existing) return existing;
    return getOrCreateSession({ roomCode, mode, participantId });
  }

  async function withRoomLock(roomCode, callback) {
    validateRoomCode(roomCode);
    return withRedisAiRoomLock(redis, roomCode, callback);
  }
  async function withSessionLock({ roomCode, mode, participantId }, callback) {
    return withRedisAiLock(redis, `${sessionKey(roomCode, mode, participantId)}:request-lock`, callback);
  }

  async function registerParticipant({ roomCode, participantId, participantToken = null, existingParticipant = false, lockHeld = false }) {
    validateParticipantId(participantId);
    const tokenHash = participantToken == null ? null : hashParticipantToken(participantToken);
    const register = async () => {
      const initialVersion = existingParticipant
        ? 0
        : ((await getSession({ roomCode, mode: 'shared' }))?.version || 0);
      const visibility = visibilityKey(roomCode);
      await redis.hsetnx(visibility, participantId, String(initialVersion));
      if (tokenHash) {
        const identities = identityKey(roomCode);
        const existingHash = await redis.hget(identities, participantId);
        if (existingHash && !safeHashEqual(existingHash, tokenHash)) throw new Error('This room identity is already registered to another session.');
        await redis.hsetnx(identities, participantId, tokenHash);
      }
      const ttl = await getEffectiveTtl(roomCode);
      await redis.expire(visibility, ttl);
      await redis.expire(identityKey(roomCode), ttl);
      const value = await redis.hget(visibility, participantId);
      return Number.parseInt(value || '0', 10) || 0;
    };
    return lockHeld ? register() : withRoomLock(roomCode, register);
  }

  async function verifyParticipantIdentity({ roomCode, participantId, participantToken }) {
    validateParticipantId(participantId);
    const stored = await redis.hget(identityKey(roomCode), participantId);
    return stored == null ? null : safeHashEqual(stored, hashParticipantToken(participantToken));
  }
  async function getParticipantVisibilityVersion({ roomCode, participantId }) {
    validateParticipantId(participantId);
    const value = await redis.hget(visibilityKey(roomCode), participantId);
    return value == null ? null : (Number.parseInt(value, 10) || 0);
  }

  async function touchRoom(roomCode, nextTtlSeconds) {
    validateRoomCode(roomCode);
    if (!Number.isInteger(nextTtlSeconds) || nextTtlSeconds < 1) return;

    const index = indexKey(roomCode);
    const keys = await redis.smembers(index);
    const pipeline = redis.pipeline();

    for (const key of keys) {
      pipeline.expire(key, nextTtlSeconds);
      pipeline.expire(messageListKey(key), nextTtlSeconds);
    }

    pipeline.expire(index, nextTtlSeconds);
    pipeline.expire(visibilityKey(roomCode), nextTtlSeconds);
    pipeline.expire(identityKey(roomCode), nextTtlSeconds);

    const results = await pipeline.exec();

    for (const [error] of results) {
      if (error) throw error;
    }
  }

  function validateMessage(input) {
    if (!input || !['user', 'assistant'].includes(input.role)) throw new Error('Invalid AI message role.');
    if (typeof input.content !== 'string' || input.content.length > 12000) throw new Error('Invalid AI message content.');
    const attachmentIds = input.attachmentIds || [];
    if (!Array.isArray(attachmentIds) || attachmentIds.length > 10 || attachmentIds.some((id) => typeof id !== 'string' || id.length > 2048)) throw new Error('Invalid AI attachment references.');
    validateParticipantId(input.authorParticipantId);
  }

  async function appendMessages({ roomCode, mode, participantId, inputs }) {
    const key = sessionKey(roomCode, mode, participantId);
    return withRedisAiLock(redis, `${key}:write-lock`, async () => {
      const raw = await redis.get(key);
      const session = parseMetadata(raw);
      if (!session) throw new Error('AI conversation has expired.');
      const listKey = messageListKey(key);
      const inlineLegacy = Array.isArray(session.messages) ? session.messages : null;
      const needsExistingMessages = Boolean(inlineLegacy?.length) || maxMessages !== null;
      const oldRows = needsExistingMessages
        ? (inlineLegacy?.length ? inlineLegacy : (await redis.lrange(listKey, 0, -1)).map((row) => JSON.parse(row)))
        : [];
      const allOld = normalizeMessages(oldRows);
      const appended = [];
      let sequence = Math.max(Number(session.version) || 0, allOld.at(-1)?.sequence || 0);
      for (const input of inputs) {
        validateMessage(input);
        sequence += 1;
        appended.push({
          id: randomUUID(), sequence, role: input.role,
          authorParticipantId: input.authorParticipantId,
          ...(input.requestId ? { requestId: input.requestId } : {}),
          authorName: typeof input.authorName === 'string' ? input.authorName.slice(0, 24) : '',
          content: input.content,
          attachmentIds: input.attachmentIds || [],
          ...(input.analysis && typeof input.analysis === 'object' ? { analysis: input.analysis } : {}),
          ...(input.role === 'assistant' && normalizeAiSources(input.sources).length ? { sources: normalizeAiSources(input.sources) } : {}),
          ...(input.role === 'assistant' &&
              normalizeSuggestedQuestions(input.suggestedQuestions).length
            ? {
                suggestedQuestions:
                  normalizeSuggestedQuestions(input.suggestedQuestions),
              }
            : {}),
          createdAt: Date.now(), status: 'complete',
        });
      }
      const combined = [...allOld, ...appended];
      const removedMessages = maxMessages === null ? [] : combined.slice(0, Math.max(0, combined.length - maxMessages));
      const retained = maxMessages === null ? combined : combined.slice(-maxMessages);
      const effectiveTtl = await getEffectiveTtl(roomCode);
      session.updatedAt = Date.now();
      session.expiresAt = session.updatedAt + effectiveTtl * 1000;
      session.version = sequence;
      session.schemaVersion = 3;
      delete session.messages;

      const multi = redis.multi();
      if (inlineLegacy?.length) {
        multi.del(listKey);
        if (retained.length) multi.rpush(listKey, ...retained.map((message) => JSON.stringify(message)));
      } else if (appended.length) {
        multi.rpush(listKey, ...appended.map((message) => JSON.stringify(message)));
        if (maxMessages !== null) multi.ltrim(listKey, -maxMessages, -1);
      }
      multi.set(key, JSON.stringify(session), 'EX', effectiveTtl);
      multi.expire(indexKey(roomCode), effectiveTtl);
      multi.expire(listKey, effectiveTtl);
      const transactionResults = await multi.exec();
      const transactionError = transactionResults?.find((entry) => Array.isArray(entry) && entry[0]);
      if (transactionError) throw transactionError[0];

      const resultSession = await readSessionByKey(key);
      return {
        session: resultSession,
        ...(inputs.length === 1 ? { message: appended[0] } : { messages: appended }),
        removedAttachmentIds: [...new Set(removedMessages.flatMap((message) => message.attachmentIds || []))],
      };
    });
  }

  async function appendMessage(input) {
    return appendMessages({ ...input, inputs: [input] });
  }
  async function appendTurn({ roomCode, mode, participantId, userMessage, assistantMessage }) {
    return appendMessages({ roomCode, mode, participantId, inputs: [userMessage, assistantMessage] });
  }

  async function deletePrivateSessionWithAttachments(roomCode, participantId) {
    const key = sessionKey(roomCode, 'private', participantId);
    const session = await readSessionByKey(key);
    const deleted = await redis.del(key, messageListKey(key));
    await redis.srem(indexKey(roomCode), key);
    const attachments = (session?.messages || []).flatMap((message) => (message.attachmentIds || []).map((id) => ({ roomCode, mode: 'private', participantId, id })));
    return { deleted: deleted > 0, attachmentIds: attachments.map((item) => item.id), attachments };
  }
  async function deletePrivateSession(roomCode, participantId) {
    return (await deletePrivateSessionWithAttachments(roomCode, participantId)).deleted;
  }
  async function deleteRoomSessionsWithAttachments(roomCode) {
    const index = indexKey(roomCode);
    const keys = await redis.smembers(index);
    const sessions = await Promise.all(keys.map((key) => readSessionByKey(key)));
    const attachments = sessions.filter(Boolean).flatMap((session) => (session.messages || []).flatMap((message) => (message.attachmentIds || []).map((id) => ({ roomCode, mode: session.mode, participantId: session.ownerParticipantId || null, id }))));
    const allKeys = keys.flatMap((key) => [key, messageListKey(key)]);
    if (allKeys.length) await redis.del(...allKeys);
    await redis.del(index, visibilityKey(roomCode), identityKey(roomCode));
    return { deleted: keys.length, attachmentIds: attachments.map((item) => item.id), attachments };
  }
  async function deleteRoomSessions(roomCode) {
    return (await deleteRoomSessionsWithAttachments(roomCode)).deleted;
  }

  return {
    getSession, getOrCreateSession, appendMessage, appendTurn,
    deletePrivateSession, deleteRoomSessions,
    deletePrivateSessionWithAttachments, deleteRoomSessionsWithAttachments,
    registerParticipant, verifyParticipantIdentity, getParticipantVisibilityVersion,
    touchRoom, withRoomLock, withSessionLock,
  };
}
