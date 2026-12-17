import { randomUUID } from 'node:crypto';

const PREFIX = 'inflix:ai:v1';
const DEFAULT_TTL_SECONDS = 6 * 60 * 60;
const MAX_MESSAGES = 20;

const roomCodePattern = /^[A-Z2-9]{6}$/;
const participantIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateRoomCode(roomCode) {
  if (typeof roomCode !== 'string' || !roomCodePattern.test(roomCode)) {
    throw new Error('Invalid room code.');
  }
}

function validateParticipantId(participantId) {
  if (
    typeof participantId !== 'string' ||
    !participantIdPattern.test(participantId)
  ) {
    throw new Error('Invalid participant ID.');
  }
}

function sessionKey(roomCode, mode, participantId) {
  validateRoomCode(roomCode);

  if (mode === 'shared') {
    return `${PREFIX}:room:${roomCode}:shared`;
  }

  if (mode === 'private') {
    validateParticipantId(participantId);
    return `${PREFIX}:room:${roomCode}:private:${participantId}`;
  }

  throw new Error('Invalid AI session mode.');
}

function indexKey(roomCode) {
  validateRoomCode(roomCode);
  return `${PREFIX}:room:${roomCode}:index`;
}

function parseSession(value) {
  if (!value) return null;

  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Stored AI session data is invalid.');
  }
}

export function createAiSessionStore(
  redis,
  {
    ttlSeconds = DEFAULT_TTL_SECONDS,
    maxMessages = MAX_MESSAGES,
    getRoomTtlSeconds = null,
  } = {},
) {
  if (!redis || typeof redis.get !== 'function' || typeof redis.set !== 'function') {
    throw new Error('A Redis client is required.');
  }

  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1) {
    throw new Error('AI session TTL must be a positive integer.');
  }

  if (!Number.isInteger(maxMessages) || maxMessages < 1) {
    throw new Error('AI session message limit must be a positive integer.');
  }

  async function getEffectiveTtl(roomCode) {
    if (!getRoomTtlSeconds) return ttlSeconds;

    const remaining = await getRoomTtlSeconds(roomCode);

    if (!Number.isInteger(remaining) || remaining < 1) {
      throw new Error('The INFLIX room has expired.');
    }

    return Math.min(ttlSeconds, remaining);
  }

  async function getSession({ roomCode, mode, participantId }) {
    const key = sessionKey(roomCode, mode, participantId);
    return parseSession(await redis.get(key));
  }

  async function getOrCreateSession({
    roomCode,
    mode,
    participantId,
  }) {
    const key = sessionKey(roomCode, mode, participantId);
    const effectiveTtl = await getEffectiveTtl(roomCode);
    const now = Date.now();

    const session = {
      schemaVersion: 1,
      id: randomUUID(),
      roomCode,
      mode,
      ownerParticipantId: mode === 'private' ? participantId : null,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + effectiveTtl * 1000,
      version: 0,
      messages: [],
    };

    const created = await redis.set(
      key,
      JSON.stringify(session),
      'EX',
      effectiveTtl,
      'NX',
    );

    await redis.sadd(indexKey(roomCode), key);
    await redis.expire(indexKey(roomCode), effectiveTtl);

    if (created === 'OK') return session;

    const existing = await redis.get(key);
    if (!existing) {
      return getOrCreateSession({ roomCode, mode, participantId });
    }

    return parseSession(existing);
  }

  async function appendMessage({
    roomCode,
    mode,
    participantId,
    authorParticipantId,
    authorName,
    role,
    content,
    attachmentIds = [],
  }) {
    if (!['user', 'assistant'].includes(role)) {
      throw new Error('Invalid AI message role.');
    }

    if (typeof content !== 'string' || content.length > 12000) {
      throw new Error('Invalid AI message content.');
    }

    if (
      !Array.isArray(attachmentIds) ||
      attachmentIds.length > 10 ||
      attachmentIds.some((id) => typeof id !== 'string')
    ) {
      throw new Error('Invalid AI attachment references.');
    }

    validateParticipantId(authorParticipantId);

    const key = sessionKey(roomCode, mode, participantId);
    const lock = `${key}:lock`;
    const lockToken = randomUUID();

    let acquired = false;

    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await redis.set(lock, lockToken, 'PX', 5000, 'NX');

      if (result === 'OK') {
        acquired = true;
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    if (!acquired) {
      throw new Error('AI conversation is busy. Please try again.');
    }

    try {
      const session = parseSession(await redis.get(key));

      if (!session) {
        throw new Error('AI conversation has expired.');
      }

      const effectiveTtl = await getEffectiveTtl(roomCode);

      const message = {
        id: randomUUID(),
        role,
        authorParticipantId,
        authorName:
          typeof authorName === 'string' ? authorName.slice(0, 24) : '',
        content,
        attachmentIds,
        createdAt: Date.now(),
        status: 'complete',
      };

      session.messages.push(message);
      const removedMessages = session.messages.slice(0, -maxMessages);
      session.messages = session.messages.slice(-maxMessages);
      const removedAttachmentIds = [
        ...new Set(removedMessages.flatMap((item) => item.attachmentIds || [])),
      ];
      session.updatedAt = Date.now();
      session.expiresAt = session.updatedAt + effectiveTtl * 1000;
      session.version += 1;

      await redis.set(key, JSON.stringify(session), 'EX', effectiveTtl);
      await redis.expire(indexKey(roomCode), effectiveTtl);

      return { session, message, removedAttachmentIds };
    } finally {
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        lock,
        lockToken,
      );
    }
  }

  async function deletePrivateSessionWithAttachments(roomCode, participantId) {
    const key = sessionKey(roomCode, 'private', participantId);
    const session = parseSession(await redis.get(key));
    const deleted = await redis.del(key);
    await redis.srem(indexKey(roomCode), key);

    return {
      deleted: deleted > 0,
      attachmentIds: [
        ...new Set((session?.messages || []).flatMap((message) => message.attachmentIds || [])),
      ],
    };
  }

  async function deletePrivateSession(roomCode, participantId) {
    const result = await deletePrivateSessionWithAttachments(roomCode, participantId);
    return result.deleted;
  }

  async function deleteRoomSessionsWithAttachments(roomCode) {
    const index = indexKey(roomCode);
    const keys = await redis.smembers(index);
    const sessions = keys.length
      ? await redis.mget(...keys)
      : [];

    const attachmentIds = [
      ...new Set(
        sessions
          .map(parseSession)
          .filter(Boolean)
          .flatMap((session) =>
            session.messages.flatMap((message) => message.attachmentIds || []),
          ),
      ),
    ];

    if (keys.length) {
      await redis.del(...keys);
    }

    await redis.del(index);
    return { deleted: keys.length, attachmentIds };
  }

  async function deleteRoomSessions(roomCode) {
    const result = await deleteRoomSessionsWithAttachments(roomCode);
    return result.deleted;
  }

  return {
    getSession,
    getOrCreateSession,
    appendMessage,
    deletePrivateSession,
    deleteRoomSessions,
    deletePrivateSessionWithAttachments,
    deleteRoomSessionsWithAttachments,
  };
}
