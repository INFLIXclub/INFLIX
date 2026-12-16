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
