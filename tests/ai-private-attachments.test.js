import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPrivateAttachmentStore } from '../backend/src/ai/privateAttachments.js';

const roomCode = 'ABC234';
const participantId = randomUUID();
const buffer = Buffer.from('test-image-data');

test('uploads images to private participant-scoped storage', async () => {
  process.env.AI_BLOB_READ_WRITE_TOKEN = 'test-private-token';

  let uploaded;

  const store = createPrivateAttachmentStore({
    putBlob: async (pathname, body, options) => {
      uploaded = { pathname, body, options };
      return { url: 'https://private.example/blob' };
    },
  });

  const result = await store.upload({
    roomCode,
    participantId,
    buffer,
    mimeType: 'image/png',
  });

  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.equal(result.contentType, 'image/png');
  assert.equal(result.size, buffer.length);
  assert.equal(uploaded.pathname, `ai/private/${roomCode}/${participantId}/${result.id}`);
  assert.equal(uploaded.body, buffer);
  assert.equal(uploaded.options.access, 'private');
  assert.equal(uploaded.options.token, 'test-private-token');
  assert.equal(uploaded.options.contentType, 'image/png');
  assert.equal('url' in result, false);
});

test('retrieves and deletes only the specified participant attachment', async () => {
  process.env.AI_BLOB_READ_WRITE_TOKEN = 'test-private-token';

  const calls = [];
  const store = createPrivateAttachmentStore({
    getBlob: async (...args) => {
      calls.push(['get', ...args]);
      return { statusCode: 200, stream: null };
    },
    deleteBlob: async (...args) => {
      calls.push(['delete', ...args]);
    },
  });

  const attachmentId = randomUUID();

  await store.retrieve({ roomCode, participantId, attachmentId });
  await store.remove({ roomCode, participantId, attachmentId });

  assert.equal(calls.length, 2);
  assert.equal(calls[0][1], `ai/private/${roomCode}/${participantId}/${attachmentId}`);
  assert.equal(calls[0][2].access, 'private');
  assert.equal(calls[0][2].token, 'test-private-token');
  assert.equal(calls[1][1], `ai/private/${roomCode}/${participantId}/${attachmentId}`);
  assert.equal(calls[1][2].token, 'test-private-token');
});

test('rejects invalid room codes, participant IDs and attachment IDs', async () => {
  const store = createPrivateAttachmentStore();

  await assert.rejects(
    store.retrieve({ roomCode: 'INVALID', participantId, attachmentId: randomUUID() }),
    /Invalid room code/,
  );

  await assert.rejects(
    store.retrieve({ roomCode, participantId: 'not-a-uuid', attachmentId: randomUUID() }),
    /Invalid participant ID/,
  );

  await assert.rejects(
    store.retrieve({ roomCode, participantId, attachmentId: 'not-a-uuid' }),
    /Invalid attachment ID/,
  );
});

test('rejects unsupported image types and oversized uploads', async () => {
  const store = createPrivateAttachmentStore({
    putBlob: async () => {
      throw new Error('Upload should not have been attempted.');
    },
  });

  await assert.rejects(
    store.upload({ roomCode, participantId, buffer, mimeType: 'image/gif' }),
    /Only JPEG, PNG and WebP/,
  );

  await assert.rejects(
    store.upload({
      roomCode,
      participantId,
      buffer: Buffer.alloc(8 * 1024 * 1024 + 1),
      mimeType: 'image/png',
    }),
    (error) => error.status === 413,
  );
});

test('fails safely when private Blob storage is not configured', async () => {
  const previous = process.env.AI_BLOB_READ_WRITE_TOKEN;
  delete process.env.AI_BLOB_READ_WRITE_TOKEN;

  try {
    const store = createPrivateAttachmentStore();

    await assert.rejects(
      store.upload({ roomCode, participantId, buffer, mimeType: 'image/png' }),
      (error) => error.status === 503,
    );
  } finally {
    if (previous !== undefined) {
      process.env.AI_BLOB_READ_WRITE_TOKEN = previous;
    }
  }
});


test('shared room images use a separate private namespace without participant ownership', async () => {
  process.env.AI_BLOB_READ_WRITE_TOKEN = 'test-private-token';
  let uploaded;
  const store = createPrivateAttachmentStore({
    putBlob: async (pathname, body, options) => {
      uploaded = { pathname, body, options };
      return { url: 'https://private.example/blob' };
    },
  });

  const result = await store.upload({
    roomCode,
    mode: 'shared',
    buffer,
    mimeType: 'image/png',
  });

  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.equal(uploaded.pathname, `ai/shared/${roomCode}/${result.id}`);
  assert.equal(uploaded.options.access, 'private');
  assert.equal(uploaded.options.token, 'test-private-token');
});
