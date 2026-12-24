import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { normalizeAiSources } from './sources.js';
import { normalizeSuggestedQuestions } from './suggestions.js';

const DEFAULT_TTL_SECONDS = null;
const DEFAULT_MAX_MESSAGES = null;
const roomPattern = /^[A-Z2-9]{6}$/;
const participantPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createMemoryAiSessionStore({
  ttlSeconds = DEFAULT_TTL_SECONDS,
  maxMessages = DEFAULT_MAX_MESSAGES,
} = {}) {
  if (ttlSeconds !== null && (!Number.isInteger(ttlSeconds) || ttlSeconds < 1)) {
    throw new Error('AI session TTL must be null or a positive integer.');
  }
  if (maxMessages !== null && (!Number.isInteger(maxMessages) || maxMessages < 1)) {
    throw new Error('AI session message limit must be null or a positive integer.');
  }

  const sessions = new Map();
  const roomIndexes = new Map();
  const locks = new Map();
  const visibility = new Map();
  const identities = new Map();

  function validateRoom(roomCode) {
    if (typeof roomCode !== 'string' || !roomPattern.test(roomCode)) throw new Error('Invalid room code.');
  }
  function validateParticipant(participantId) {
    if (typeof participantId !== 'string' || !participantPattern.test(participantId)) {
      throw new Error('Invalid participant ID.');
    }
  }
  function hashParticipantToken(token) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) {
      throw new Error('Invalid participant token.');
    }
    return createHash('sha256').update(token).digest('hex');
  }
  function safeHashEqual(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
    return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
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
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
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
    const current = new Promise((resolve) => { release = resolve; });
    locks.set(key, current);
    await previous;
    try {
      return await callback();
    } finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  }
  async function withRoomLock(roomCode, callback) {
    validateRoom(roomCode);
    return withLock(`room:${roomCode}`, callback);
  }
  async function withSessionLock({ roomCode, mode, participantId }, callback) {
    return withLock(`request:${keyFor(roomCode, mode, participantId)}`, callback);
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
      const expiresAt = ttlSeconds === null ? null : now + ttlSeconds * 1000;
      const session = {
        schemaVersion: 2,
        id: randomUUID(),
        roomCode,
        mode,
        ownerParticipantId: mode === 'private' ? participantId : null,
        createdAt: now,
        updatedAt: now,
        expiresAt,
        version: 0,
        messages: [],
      };
      sessions.set(key, { session, expiresAt });
      indexSession(roomCode, key);
      return session;
    });
  }

  async function registerParticipant({
    roomCode,
    participantId,
    participantToken = null,
    existingParticipant = false,
    lockHeld = false,
  }) {
    validateParticipant(participantId);
    const tokenHash = participantToken === null || participantToken === undefined ? null : hashParticipantToken(participantToken);
    const register = async () => {
      if (!visibility.has(roomCode)) visibility.set(roomCode, new Map());
      const cursors = visibility.get(roomCode);
      if (!cursors.has(participantId)) {
        const shared = await getSession({ roomCode, mode: 'shared' });
        cursors.set(participantId, existingParticipant ? 0 : (shared?.version || 0));
      }
      if (!identities.has(roomCode)) identities.set(roomCode, new Map());
      const roomIdentities = identities.get(roomCode);
      const existingHash = roomIdentities.get(participantId);
      if (tokenHash && existingHash && !safeHashEqual(existingHash, tokenHash)) {
        throw new Error('This room identity is already registered to another session.');
      }
      if (tokenHash && !existingHash) roomIdentities.set(participantId, tokenHash);
      return cursors.get(participantId);
    };
    return lockHeld ? register() : withRoomLock(roomCode, register);
  }

  async function verifyParticipantIdentity({ roomCode, participantId, participantToken }) {
    validateRoom(roomCode);
    validateParticipant(participantId);
    const storedHash = identities.get(roomCode)?.get(participantId);
    if (!storedHash) return null;
    return safeHashEqual(storedHash, hashParticipantToken(participantToken));
  }

  async function getParticipantVisibilityVersion({ roomCode, participantId }) {
    validateRoom(roomCode);
    validateParticipant(participantId);
    return visibility.get(roomCode)?.get(participantId) ?? null;
  }

  async function touchRoom(roomCode, nextTtlSeconds) {
    validateRoom(roomCode);
    if (nextTtlSeconds !== null && (!Number.isInteger(nextTtlSeconds) || nextTtlSeconds < 1)) return;
    const expiresAt = nextTtlSeconds === null ? null : Date.now() + nextTtlSeconds * 1000;
    for (const key of roomIndexes.get(roomCode) || []) {
      const entry = sessions.get(key);
      if (!entry) continue;
      entry.expiresAt = expiresAt;
      entry.session.expiresAt = expiresAt;
    }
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
    analysis = null,
    sources = [],
    suggestedQuestions = [],
  }) {
    if (!['user', 'assistant'].includes(role)) throw new Error('Invalid AI message role.');
    if (typeof content !== 'string' || content.length > 12000) throw new Error('Invalid AI message content.');
    if (!Array.isArray(attachmentIds) || attachmentIds.length > 10 || attachmentIds.some((id) => typeof id !== 'string')) {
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
        sequence: session.version + 1,
        role,
        authorParticipantId,
        authorName: typeof authorName === 'string' ? authorName.slice(0, 24) : '',
        content,
        attachmentIds,
        ...(analysis && typeof analysis === 'object' ? { analysis } : {}),
        ...(role === 'assistant' && normalizeAiSources(sources).length ? { sources: normalizeAiSources(sources) } : {}),
        ...(role === 'assistant' &&
            normalizeSuggestedQuestions(suggestedQuestions).length
          ? {
              suggestedQuestions:
                normalizeSuggestedQuestions(suggestedQuestions),
            }
          : {}),
        createdAt: now,
        status: 'complete',
      };
      session.messages.push(message);
      const removedMessages = maxMessages === null ? [] : session.messages.slice(0, -maxMessages);
      if (maxMessages !== null) session.messages = session.messages.slice(-maxMessages);
      const removedAttachmentIds = [...new Set(removedMessages.flatMap((item) => item.attachmentIds || []))];
      session.updatedAt = now;
      const expiresAt = ttlSeconds === null ? null : now + ttlSeconds * 1000;
      session.expiresAt = expiresAt;
      session.version += 1;
      sessions.set(key, { session, expiresAt });
      return { session, message, removedAttachmentIds };
    });
  }

  async function appendTurn({ roomCode, mode, participantId, userMessage, assistantMessage }) {
    const key = keyFor(roomCode, mode, participantId);
    return withLock(key, async () => {
      const session = getLiveSession(key);
      if (!session) throw new Error('AI conversation has expired.');
      const appended = [];
      for (const input of [userMessage, assistantMessage]) {
        if (!input || !['user', 'assistant'].includes(input.role)) throw new Error('Invalid AI message role.');
        if (typeof input.content !== 'string' || input.content.length > 12000) throw new Error('Invalid AI message content.');
        const attachmentIds = input.attachmentIds || [];
        if (!Array.isArray(attachmentIds) || attachmentIds.length > 10 || attachmentIds.some((id) => typeof id !== 'string')) {
          throw new Error('Invalid AI attachment references.');
        }
        validateParticipant(input.authorParticipantId);
        const message = {
          id: randomUUID(),
          sequence: session.version + appended.length + 1,
          role: input.role,
          authorParticipantId: input.authorParticipantId,
          ...(input.requestId ? { requestId: input.requestId } : {}),
          authorName: typeof input.authorName === 'string' ? input.authorName.slice(0, 24) : '',
          content: input.content,
          attachmentIds,
          ...(input.analysis && typeof input.analysis === 'object' ? { analysis: input.analysis } : {}),
          ...(input.role === 'assistant' && normalizeAiSources(input.sources).length ? { sources: normalizeAiSources(input.sources) } : {}),
          ...(input.role === 'assistant' &&
              normalizeSuggestedQuestions(input.suggestedQuestions).length
            ? {
                suggestedQuestions:
                  normalizeSuggestedQuestions(input.suggestedQuestions),
              }
            : {}),
          createdAt: Date.now(),
          status: 'complete',
        };
        appended.push(message);
      }
      // Validate both halves before mutating the live session.
      session.messages.push(...appended);
      session.version += appended.length;
      const removedMessages = maxMessages === null ? [] : session.messages.slice(0, -maxMessages);
      if (maxMessages !== null) session.messages = session.messages.slice(-maxMessages);
      const removedAttachmentIds = [...new Set(removedMessages.flatMap((item) => item.attachmentIds || []))];
      session.updatedAt = Date.now();
      const expiresAt = ttlSeconds === null ? null : Date.now() + ttlSeconds * 1000;
      session.expiresAt = expiresAt;
      sessions.set(key, { session, expiresAt });
      return { session, messages: appended, removedAttachmentIds };
    });
  }

  async function deletePrivateSessionWithAttachments(roomCode, participantId) {
    const key = keyFor(roomCode, 'private', participantId);
    const session = getLiveSession(key);
    const deleted = sessions.delete(key);
    roomIndexes.get(roomCode)?.delete(key);
    const attachments = (session?.messages || []).flatMap((message) =>
      (message.attachmentIds || []).map((id) => ({ roomCode, mode: 'private', participantId, id })),
    );
    return { deleted, attachmentIds: attachments.map((item) => item.id), attachments };
  }
  async function deletePrivateSession(roomCode, participantId) {
    const result = await deletePrivateSessionWithAttachments(roomCode, participantId);
    return result.deleted;
  }

  async function deleteRoomSessionsWithAttachments(roomCode) {
    validateRoom(roomCode);
    const keys = roomIndexes.get(roomCode) || new Set();
    const deletedCount = keys.size;
    const attachments = [];
    for (const key of [...keys]) {
      const session = getLiveSession(key);
      if (session) {
        for (const message of session.messages) {
          for (const id of message.attachmentIds || []) {
            attachments.push({
              roomCode,
              mode: session.mode,
              participantId: session.ownerParticipantId || null,
              id,
            });
          }
        }
      }
      sessions.delete(key);
    }
    roomIndexes.delete(roomCode);
    visibility.delete(roomCode);
    identities.delete(roomCode);
    return { deleted: deletedCount, attachmentIds: attachments.map((item) => item.id), attachments };
  }
  async function deleteRoomSessions(roomCode) {
    const result = await deleteRoomSessionsWithAttachments(roomCode);
    return result.deleted;
  }

  return {
    getSession,
    getOrCreateSession,
    appendMessage,
    appendTurn,
    deletePrivateSession,
    deleteRoomSessions,
    deletePrivateSessionWithAttachments,
    deleteRoomSessionsWithAttachments,
    registerParticipant,
    verifyParticipantIdentity,
    getParticipantVisibilityVersion,
    touchRoom,
    withRoomLock,
    withSessionLock,
  };
}
