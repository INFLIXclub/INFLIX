import { randomUUID } from 'node:crypto';
import { del, get, put } from '@vercel/blob';

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const ROOM_CODE_PATTERN = /^[A-Z2-9]{6}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function validateRoomCode(roomCode) {
  if (typeof roomCode !== 'string' || !ROOM_CODE_PATTERN.test(roomCode)) {
    throw new Error('Invalid room code.');
  }
}

function validateParticipantId(participantId) {
  if (typeof participantId !== 'string' || !UUID_PATTERN.test(participantId)) {
    throw new Error('Invalid participant ID.');
  }
}

function validateAttachmentId(attachmentId) {
  if (typeof attachmentId !== 'string' || !UUID_PATTERN.test(attachmentId)) {
    throw new Error('Invalid attachment ID.');
  }
}

function validateMode(mode) {
  if (mode !== 'private' && mode !== 'shared') {
    throw new Error('Invalid AI attachment mode.');
  }
}

function getPrivateToken() {
  const token = process.env.AI_BLOB_READ_WRITE_TOKEN;
  if (!token) {
    const error = new Error('Private AI image storage is not configured.');
    error.status = 503;
    throw error;
  }
  return token;
}

function attachmentPath(roomCode, mode, participantId, attachmentId) {
  validateRoomCode(roomCode);
  validateMode(mode);
  validateAttachmentId(attachmentId);

  if (mode === 'private') {
    validateParticipantId(participantId);
    return `ai/private/${roomCode}/${participantId}/${attachmentId}`;
  }

  return `ai/shared/${roomCode}/${attachmentId}`;
}

export function createPrivateAttachmentStore({
  putBlob = put,
  getBlob = get,
  deleteBlob = del,
} = {}) {
  async function upload({
    roomCode,
    participantId = null,
    mode = 'private',
    buffer,
    mimeType,
  }) {
    validateRoomCode(roomCode);
    validateMode(mode);
    if (mode === 'private') validateParticipantId(participantId);

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Invalid image data.');
    }
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      const error = new Error('Image must be smaller than 8 MB.');
      error.status = 413;
      throw error;
    }
    if (!ALLOWED_TYPES.has(mimeType)) {
      throw new Error('Only JPEG, PNG and WebP images are supported.');
    }

    const attachmentId = randomUUID();
    const pathname = attachmentPath(roomCode, mode, participantId, attachmentId);
    await putBlob(pathname, buffer, {
      access: 'private',
      addRandomSuffix: false,
      contentType: mimeType,
      token: getPrivateToken(),
    });

    return { id: attachmentId, contentType: mimeType, size: buffer.length };
  }

  async function retrieve({
    roomCode,
    participantId = null,
    mode = 'private',
    attachmentId,
  }) {
    const pathname = attachmentPath(roomCode, mode, participantId, attachmentId);
    return getBlob(pathname, {
      access: 'private',
      token: getPrivateToken(),
    });
  }

  async function remove({
    roomCode,
    participantId = null,
    mode = 'private',
    attachmentId,
  }) {
    const pathname = attachmentPath(roomCode, mode, participantId, attachmentId);
    await deleteBlob(pathname, { token: getPrivateToken() });
  }

  return { upload, retrieve, remove };
}

export async function blobResultToBuffer(result) {
  if (!result || result.statusCode !== 200 || !result.stream) {
    const error = new Error('The stored AI image could not be retrieved.');
    error.status = 404;
    throw error;
  }
  const bytes = await new Response(result.stream).arrayBuffer();
  return Buffer.from(bytes);
}

export const privateAttachments = createPrivateAttachmentStore();
