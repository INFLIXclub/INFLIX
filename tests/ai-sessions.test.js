import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import MockRedis from 'ioredis-mock';
import { createAiSessionStore } from '../backend/src/ai/sessions.js';

const roomCode = 'ABC234';
const alice = randomUUID();
const bob = randomUUID();

function setup(options = {}) {
  const redis = new MockRedis();
  const store = createAiSessionStore(redis, options);
  return { redis, store };
}

test('private conversations are isolated from other participants and shared AI', async () => {
  const { store, redis } = setup();

  try {
    const alicePrivate = await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: alice,
    });

    const bobPrivate = await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: bob,
    });

    const shared = await store.getOrCreateSession({
      roomCode,
      mode: 'shared',
    });

    assert.notEqual(alicePrivate.id, bobPrivate.id);
    assert.notEqual(alicePrivate.id, shared.id);
    assert.equal(alicePrivate.ownerParticipantId, alice);
    assert.equal(bobPrivate.ownerParticipantId, bob);
    assert.equal(shared.ownerParticipantId, null);

    await store.appendMessage({
      roomCode,
      mode: 'private',
      participantId: alice,
      authorParticipantId: alice,
      authorName: 'Alice',
      role: 'user',
      content: 'This is private.',
    });

    assert.equal(
      (await store.getSession({
        roomCode,
        mode: 'private',
        participantId: alice,
      })).messages.length,
      1,
    );

    assert.equal(
      (await store.getSession({
        roomCode,
        mode: 'private',
        participantId: bob,
      })).messages.length,
      0,
    );

    assert.equal(
      (await store.getSession({
        roomCode,
        mode: 'shared',
      })).messages.length,
      0,
    );
  } finally {
    await redis.quit();
  }
});

test('concurrent message writes preserve every message', async () => {
  const { store, redis } = setup();

  try {
    await store.getOrCreateSession({
      roomCode,
      mode: 'shared',
    });

    const writes = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        store.appendMessage({
          roomCode,
          mode: 'shared',
          authorParticipantId: alice,
          authorName: 'Alice',
          role: 'user',
          content: `Message ${index}`,
        }),
      ),
    );

    assert.equal(writes.length, 10);

    const session = await store.getSession({
      roomCode,
      mode: 'shared',
    });

    assert.equal(session.messages.length, 10);
    assert.equal(new Set(session.messages.map((message) => message.id)).size, 10);
    assert.equal(session.version, 10);
  } finally {
    await redis.quit();
  }
});

test('private cleanup does not delete another participant or shared history', async () => {
  const { store, redis } = setup();

  try {
    await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: alice,
    });

    await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: bob,
    });

    await store.getOrCreateSession({
      roomCode,
      mode: 'shared',
    });

    assert.equal(await store.deletePrivateSession(roomCode, alice), true);
    assert.equal(await store.getSession({
      roomCode,
      mode: 'private',
      participantId: alice,
    }), null);

    assert.ok(await store.getSession({
      roomCode,
      mode: 'private',
      participantId: bob,
    }));

    assert.ok(await store.getSession({
      roomCode,
      mode: 'shared',
    }));
  } finally {
    await redis.quit();
  }
});

test('room cleanup deletes every indexed AI session', async () => {
  const { store, redis } = setup();

  try {
    await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: alice,
    });

    await store.getOrCreateSession({
      roomCode,
      mode: 'private',
      participantId: bob,
    });

    await store.getOrCreateSession({
      roomCode,
      mode: 'shared',
    });

    assert.equal(await store.deleteRoomSessions(roomCode), 3);

    assert.equal(await store.getSession({
      roomCode,
      mode: 'private',
      participantId: alice,
    }), null);

    assert.equal(await store.getSession({
      roomCode,
      mode: 'private',
      participantId: bob,
    }), null);

    assert.equal(await store.getSession({
      roomCode,
      mode: 'shared',
    }), null);

    assert.equal(await store.deleteRoomSessions(roomCode), 0);
  } finally {
    await redis.quit();
  }
});

test('session message history respects its configured maximum', async () => {
  const { store, redis } = setup({ maxMessages: 3 });

  try {
    await store.getOrCreateSession({
      roomCode,
      mode: 'shared',
    });

    for (let index = 0; index < 5; index++) {
      await store.appendMessage({
        roomCode,
        mode: 'shared',
        authorParticipantId: alice,
        role: 'user',
        content: `Message ${index}`,
      });
    }

    const session = await store.getSession({
      roomCode,
      mode: 'shared',
    });

    assert.deepEqual(
      session.messages.map((message) => message.content),
      ['Message 2', 'Message 3', 'Message 4'],
    );

    assert.equal(session.version, 5);
  } finally {
    await redis.quit();
  }
});

test('invalid room codes and participant IDs are rejected', async () => {
  const { store, redis } = setup();

  try {
    await assert.rejects(
      store.getOrCreateSession({
        roomCode: 'INVALID',
        mode: 'shared',
      }),
      /Invalid room code/,
    );

    await assert.rejects(
      store.getOrCreateSession({
        roomCode,
        mode: 'private',
        participantId: 'not-a-uuid',
      }),
      /Invalid participant ID/,
    );
  } finally {
    await redis.quit();
  }
});
