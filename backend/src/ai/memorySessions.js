import { randomUUID } from 'node:crypto';

const DEFAULT_TTL_SECONDS = 6 * 60 * 60;
const DEFAULT_MAX_MESSAGES = 20;
const roomPattern = /^[A-Z2-9]{6}$/;
const participantPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createMemoryAiSessionStore({
  ttlSeconds = DEFAULT_TTL_SECONDS,
  maxMessages = DEFAULT_MAX_MESSAGES,
} = {}) {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1) {
    throw new Error('AI session TTL must be a positive integer.');
  }

  if (!Number.isInteger(maxMessages) || maxMessages < 1) {
    throw new Error('AI session message limit must be a positive integer.');
  }

  const sessions = new Map();
  const roomIndexes = new Map();
  const locks = new Map();

  function validateRoom(roomCode) {
    if (typeof roomCode !== 'string' || !roomPattern.test(roomCode)) {
      throw new Error('Invalid room code.');
    }
  }

  function validateParticipant(participantId) {
    if (
      typeof participantId !== 'string' ||
      !participantPattern.test(participantId)
    ) {
      throw new Error('Invalid participant ID.');
    }
  }

  function keyFor(roomCode, mode, participantId) {
    validateRoom(roomCode);

    if (mode === 'shared') return `${roomCode}:shared`;

    if (mode === 'private') {
      validateParticipant(participantId);
      return `${roomCode}:private:${participantId}`;
    }

    throw new Error('Invalid AI session mode.');
  }

  function getLiveSession(key) {
    const entry = sessions.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= Date.now()) {
      sessions.delete(key);
      roomIndexes.get(entry.session.roomCode)?.delete(key);
      return null;
    }

    return entry.session;
  }

  function indexSession(roomCode, key) {
    if (!roomIndexes.has(roomCode)) roomIndexes.set(roomCode, new Set());
    roomIndexes.get(roomCode).add(key);
  }

  async function withLock(key, callback) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });

    locks.set(key, current);
    await previous;

    try {
      return await callback();
    } finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  }

  async function getSession({ roomCode, mode, participantId }) {
    return getLiveSession(keyFor(roomCode, mode, participantId));
  }

  async function getOrCreateSession({ roomCode, mode, participantId }) {
    const key = keyFor(roomCode, mode, participantId);
    const existing = getLiveSession(key);
    if (existing) return existing;

    return withLock(key, async () => {
      const current = getLiveSession(key);
      if (current) return current;

      const now = Date.now();
      const session = {
        schemaVersion: 1,
        id: randomUUID(),
        roomCode,
        mode,
        ownerParticipantId: mode === 'private' ? participantId : null,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + ttlSeconds * 1000,
        version: 0,
        messages: [],
      };

      sessions.set(key, {
        session,
        expiresAt: session.expiresAt,
      });
      indexSession(roomCode, key);
      return session;
    });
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

    validateParticipant(authorParticipantId);

    const key = keyFor(roomCode, mode, participantId);

    return withLock(key, async () => {
      const session = getLiveSession(key);
      if (!session) throw new Error('AI conversation has expired.');

      const now = Date.now();
      const message = {
        id: randomUUID(),
        role,
        authorParticipantId,
        authorName: typeof authorName === 'string' ? authorName.slice(0, 24) : '',
        content,
        attachmentIds,
        createdAt: now,
        status: 'complete',
      };

      session.messages.push(message);
      const removedMessages = session.messages.slice(0, -maxMessages);
      session.messages = session.messages.slice(-maxMessages);
      const removedAttachmentIds = [
        ...new Set(removedMessages.flatMap((item) => item.attachmentIds || [])),
      ];
      session.updatedAt = now;
      session.expiresAt = now + ttlSeconds * 1000;
      session.version += 1;

      sessions.set(key, {
        session,
        expiresAt: session.expiresAt,
      });

      return { session, message, removedAttachmentIds };
    });
  }

  async function deletePrivateSessionWithAttachments(roomCode, participantId) {
    const key = keyFor(roomCode, 'private', participantId);
    const session = getLiveSession(key);
    const deleted = sessions.delete(key);
    roomIndexes.get(roomCode)?.delete(key);

    return {
      deleted,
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
    validateRoom(roomCode);
    const keys = roomIndexes.get(roomCode) || new Set();
    const deletedCount = keys.size;
    const attachmentIds = [];

    for (const key of [...keys]) {
      const session = getLiveSession(key);
      if (session) {
        attachmentIds.push(
          ...session.messages.flatMap((message) => message.attachmentIds || []),
        );
      }
      sessions.delete(key);
    }

    roomIndexes.delete(roomCode);
    return { deleted: deletedCount, attachmentIds: [...new Set(attachmentIds)] };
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
