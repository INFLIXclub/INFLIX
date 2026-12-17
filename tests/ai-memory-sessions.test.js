import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createMemoryAiSessionStore } from '../backend/src/ai/memorySessions.js';

const roomCode = 'ABC234';
const alice = randomUUID();
const bob = randomUUID();

test('private sessions are isolated from other participants and shared AI', async () => {
  const store = createMemoryAiSessionStore();

  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: alice });
  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: bob });
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  await store.appendMessage({
    roomCode,
    mode: 'private',
    participantId: alice,
    authorParticipantId: alice,
    role: 'user',
    content: 'Alice private message',
  });

  assert.equal((await store.getSession({ roomCode, mode: 'private', participantId: alice })).messages.length, 1);
  assert.equal((await store.getSession({ roomCode, mode: 'private', participantId: bob })).messages.length, 0);
  assert.equal((await store.getSession({ roomCode, mode: 'shared' })).messages.length, 0);
});

test('concurrent writes preserve every message', async () => {
  const store = createMemoryAiSessionStore();
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      store.appendMessage({
        roomCode,
        mode: 'shared',
        authorParticipantId: alice,
        role: 'user',
        content: `Message ${index}`,
      }),
    ),
  );

  const session = await store.getSession({ roomCode, mode: 'shared' });
  assert.equal(session.messages.length, 10);
  assert.equal(session.version, 10);
  assert.equal(new Set(session.messages.map((message) => message.id)).size, 10);
});

test('private cleanup preserves other private and shared sessions', async () => {
  const store = createMemoryAiSessionStore();

  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: alice });
  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: bob });
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  assert.equal(await store.deletePrivateSession(roomCode, alice), true);
  assert.equal(await store.getSession({ roomCode, mode: 'private', participantId: alice }), null);
  assert.ok(await store.getSession({ roomCode, mode: 'private', participantId: bob }));
  assert.ok(await store.getSession({ roomCode, mode: 'shared' }));
});

test('room cleanup deletes all sessions belonging to that room', async () => {
  const store = createMemoryAiSessionStore();

  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: alice });
  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: bob });
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  assert.equal(await store.deleteRoomSessions(roomCode), 3);
  assert.equal(await store.getSession({ roomCode, mode: 'private', participantId: alice }), null);
  assert.equal(await store.getSession({ roomCode, mode: 'private', participantId: bob }), null);
  assert.equal(await store.getSession({ roomCode, mode: 'shared' }), null);
});

test('session history respects the configured maximum', async () => {
  const store = createMemoryAiSessionStore({ maxMessages: 3 });
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  for (let index = 0; index < 5; index++) {
    await store.appendMessage({
      roomCode,
      mode: 'shared',
      authorParticipantId: alice,
      role: 'user',
      content: `Message ${index}`,
    });
  }

  const session = await store.getSession({ roomCode, mode: 'shared' });
  assert.deepEqual(session.messages.map((message) => message.content), [
    'Message 2',
    'Message 3',
    'Message 4',
  ]);
});

test('expired sessions are no longer available', async () => {
  const store = createMemoryAiSessionStore({ ttlSeconds: 1 });
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  await new Promise((resolve) => setTimeout(resolve, 1100));

  assert.equal(await store.getSession({ roomCode, mode: 'shared' }), null);
});


test('default session storage retains the full room conversation until room cleanup', async () => {
  const store = createMemoryAiSessionStore();
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  for (let index = 0; index < 35; index++) {
    await store.appendMessage({
      roomCode,
      mode: 'shared',
      authorParticipantId: alice,
      role: 'user',
      content: `Retained message ${index}`,
    });
  }

  const session = await store.getSession({ roomCode, mode: 'shared' });
  assert.equal(session.messages.length, 35);
  assert.equal(session.messages[0].content, 'Retained message 0');
  assert.equal(session.messages.at(-1).content, 'Retained message 34');
});

test('new shared AI participants cannot see earlier messages and reconnect keeps their boundary', async () => {
  const store = createMemoryAiSessionStore();
  await store.getOrCreateSession({ roomCode, mode: 'shared' });
  const aliceCursor = await store.registerParticipant({ roomCode, participantId: alice });

  const oldImageId = randomUUID();
  const newImageId = randomUUID();
  await store.appendMessage({
    roomCode, mode: 'shared', authorParticipantId: alice, role: 'user',
    content: 'Before Bob joined', attachmentIds: [oldImageId],
  });
  const bobCursor = await store.registerParticipant({ roomCode, participantId: bob });
  await store.appendMessage({
    roomCode, mode: 'shared', authorParticipantId: alice, role: 'assistant',
    content: 'After Bob joined', attachmentIds: [newImageId],
  });

  const session = await store.getSession({ roomCode, mode: 'shared' });
  const aliceVisible = session.messages.filter((message) => message.sequence > aliceCursor);
  const bobVisible = session.messages.filter((message) => message.sequence > bobCursor);

  assert.equal(aliceVisible.length, 2);
  assert.deepEqual(bobVisible.map((message) => message.content), ['After Bob joined']);
  assert.deepEqual(bobVisible.flatMap((message) => message.attachmentIds), [newImageId]);
  assert.ok(!bobVisible.some((message) => (message.attachmentIds || []).includes(oldImageId)));
  assert.equal(await store.registerParticipant({ roomCode, participantId: bob }), bobCursor);
});

test('room cleanup returns private and shared attachment references for deletion', async () => {
  const store = createMemoryAiSessionStore();
  const privateSession = await store.getOrCreateSession({ roomCode, mode: 'private', participantId: alice });
  const sharedSession = await store.getOrCreateSession({ roomCode, mode: 'shared' });
  const privateAttachmentId = randomUUID();
  const sharedAttachmentId = randomUUID();

  await store.appendMessage({
    roomCode, mode: 'private', participantId: alice, authorParticipantId: alice,
    role: 'user', content: 'private image', attachmentIds: [privateAttachmentId],
  });
  await store.appendMessage({
    roomCode, mode: 'shared', authorParticipantId: bob,
    role: 'user', content: 'shared image', attachmentIds: [sharedAttachmentId],
  });

  const result = await store.deleteRoomSessionsWithAttachments(roomCode);
  assert.equal(result.deleted, 2);
  assert.equal(result.attachments.length, 2);
  assert.ok(result.attachments.some((item) => item.mode === 'private' && item.participantId === alice && item.id === privateAttachmentId));
  assert.ok(result.attachments.some((item) => item.mode === 'shared' && item.participantId === null && item.id === sharedAttachmentId));
  assert.ok(privateSession.id);
  assert.ok(sharedSession.id);
});

test('private request lock can safely append messages inside the protected turn', async () => {
  const store = createMemoryAiSessionStore();
  await store.getOrCreateSession({ roomCode, mode: 'private', participantId: alice });

  await store.withSessionLock({ roomCode, mode: 'private', participantId: alice }, async () => {
    await store.appendMessage({
      roomCode, mode: 'private', participantId: alice,
      authorParticipantId: alice, role: 'user', content: 'inside request lock',
    });
  });

  const session = await store.getSession({ roomCode, mode: 'private', participantId: alice });
  assert.equal(session.messages.length, 1);
});

test('a complete AI turn persists sanitized research sources only on the assistant message', async () => {
  const store = createMemoryAiSessionStore();
  await store.getOrCreateSession({ roomCode, mode: 'shared' });

  const result = await store.appendTurn({
    roomCode,
    mode: 'shared',
    userMessage: {
      authorParticipantId: alice,
      authorName: 'Alice',
      role: 'user',
      content: 'Find the latest movie rankings',
      sources: [
        { title: 'Must not be stored on user message', url: 'https://user.example.com', domain: 'user.example.com' },
      ],
    },
    assistantMessage: {
      authorParticipantId: alice,
      authorName: 'INFLIX AI',
      role: 'assistant',
      content: 'Here are the latest rankings.',
      sources: [
        { title: 'IMDb rankings', url: 'https://www.imdb.com/chart/top/', domain: 'imdb.com' },
        { title: 'Unsafe source', url: 'javascript:alert(1)', domain: 'unsafe.example' },
        { title: 'Credential URL', url: 'https://user:pass@example.com', domain: 'example.com' },
      ],
    },
  });

  assert.equal(result.messages.length, 2);
  assert.deepEqual(result.messages.map((message) => message.sequence), [1, 2]);
  assert.equal(result.session.version, 2);
  assert.equal(result.messages[0].sources, undefined);
  assert.deepEqual(result.messages[1].sources, [
    {
      title: 'IMDb rankings',
      url: 'https://www.imdb.com/chart/top/',
      domain: 'imdb.com',
    },
  ]);

  const saved = await store.getSession({ roomCode, mode: 'shared' });
  assert.deepEqual(saved.messages[1].sources, result.messages[1].sources);
});

test('participant identity token remains bound to the owner until room cleanup', async () => {
  const store = createMemoryAiSessionStore();
  const originalToken = 'a'.repeat(48);
  const replacementToken = 'b'.repeat(48);

  await store.registerParticipant({
    roomCode,
    participantId: alice,
    participantToken: originalToken,
  });
  assert.equal(await store.verifyParticipantIdentity({
    roomCode, participantId: alice, participantToken: originalToken,
  }), true);
  assert.equal(await store.verifyParticipantIdentity({
    roomCode, participantId: alice, participantToken: replacementToken,
  }), false);
  await assert.rejects(
    store.registerParticipant({ roomCode, participantId: alice, participantToken: replacementToken }),
    /already registered/,
  );

  await store.deleteRoomSessionsWithAttachments(roomCode);
  assert.equal(await store.verifyParticipantIdentity({
    roomCode, participantId: alice, participantToken: originalToken,
  }), null);
});

test('participant registration can run inside an already-held room lock', async () => {
  const store = createMemoryAiSessionStore();
  const token = 'c'.repeat(48);
  const cursor = await store.withRoomLock(roomCode, () => store.registerParticipant({
    roomCode,
    participantId: alice,
    participantToken: token,
    lockHeld: true,
  }));
  assert.equal(cursor, 0);
  assert.equal(await store.verifyParticipantIdentity({
    roomCode, participantId: alice, participantToken: token,
  }), true);
});
