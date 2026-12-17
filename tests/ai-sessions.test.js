import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import MockRedis from 'ioredis-mock';
import { createAiSessionStore } from '../backend/src/ai/sessions.js';

const roomCode = 'ABC234';
const alice = randomUUID();
const bob = randomUUID();

async function setup(options = {}) {
  const redis = new MockRedis();
  await redis.flushdb();
  const store = createAiSessionStore(redis, options);
  return { redis, store };
}

test('private conversations are isolated from other participants and shared AI', async () => {
  const { store, redis } = await setup();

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
  const { store, redis } = await setup();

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
  const { store, redis } = await setup();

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
  const { store, redis } = await setup();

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
  const { store, redis } = await setup({ maxMessages: 3 });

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
  const { store, redis } = await setup();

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


test('default Redis session storage does not truncate room history', async () => {
  const { store, redis } = await setup();
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    for (let index = 0; index < 35; index++) {
      await store.appendMessage({
        roomCode, mode: 'shared', authorParticipantId: alice,
        role: 'user', content: `Retained message ${index}`,
      });
    }
    const session = await store.getSession({ roomCode, mode: 'shared' });
    assert.equal(session.messages.length, 35);
    assert.equal(session.messages[0].content, 'Retained message 0');
  } finally {
    await redis.quit();
  }
});

test('Redis shared history boundary is per participant and survives re-registration', async () => {
  const { store, redis } = await setup();
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    const aliceCursor = await store.registerParticipant({ roomCode, participantId: alice });
    await store.appendMessage({
      roomCode, mode: 'shared', authorParticipantId: alice,
      role: 'user', content: 'Earlier shared message',
    });
    const bobCursor = await store.registerParticipant({ roomCode, participantId: bob });
    await store.appendMessage({
      roomCode, mode: 'shared', authorParticipantId: alice,
      role: 'assistant', content: 'Later shared message',
    });
    const session = await store.getSession({ roomCode, mode: 'shared' });
    assert.deepEqual(session.messages.filter((message) => message.sequence > bobCursor).map((message) => message.content), ['Later shared message']);
    assert.equal(await store.registerParticipant({ roomCode, participantId: bob }), bobCursor);
    assert.equal(await store.getParticipantVisibilityVersion({ roomCode, participantId: alice }), aliceCursor);
  } finally {
    await redis.quit();
  }
});

test('Redis participant identity token remains bound until room cleanup', async () => {
  const { store, redis } = await setup();
  const token = 'a'.repeat(48);
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    await store.registerParticipant({ roomCode, participantId: alice, participantToken: token });
    assert.equal(await store.verifyParticipantIdentity({
      roomCode, participantId: alice, participantToken: token,
    }), true);
    assert.equal(await store.verifyParticipantIdentity({
      roomCode, participantId: alice, participantToken: 'b'.repeat(48),
    }), false);
    await assert.rejects(
      store.registerParticipant({ roomCode, participantId: alice, participantToken: 'b'.repeat(48) }),
      /already registered/,
    );
    await store.deleteRoomSessionsWithAttachments(roomCode);
    assert.equal(await store.verifyParticipantIdentity({
      roomCode, participantId: alice, participantToken: token,
    }), null);
  } finally {
    await redis.quit();
  }
});

test('Redis atomically persists sanitized research sources only on the assistant message', async () => {
  const { store, redis } = await setup();
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    const result = await store.appendTurn({
      roomCode,
      mode: 'shared',
      userMessage: {
        authorParticipantId: alice,
        role: 'user',
        content: 'Find the latest movie rankings',
        sources: [
          { title: 'Must not be stored on user message', url: 'https://user.example.com', domain: 'user.example.com' },
        ],
      },
      assistantMessage: {
        authorParticipantId: alice,
        role: 'assistant',
        content: 'Here are the latest rankings.',
        sources: [
          { title: 'IMDb rankings', url: 'https://www.imdb.com/chart/top/', domain: 'imdb.com' },
          { title: 'Unsafe source', url: 'javascript:alert(1)', domain: 'unsafe.example' },
          { title: 'Credential URL', url: 'https://user:pass@example.com', domain: 'example.com' },
        ],
      },
    });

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
  } finally {
    await redis.quit();
  }
});

test('room activity refreshes AI session, visibility, and identity retention together', async () => {
  const redis = new MockRedis();
  const roomKey = `inflix:room:${roomCode}`;
  await redis.set(roomKey, 'active', 'EX', 5);
  const store = createAiSessionStore(redis, {
    getRoomTtlSeconds: (code) => redis.ttl(`inflix:room:${code}`),
  });
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    await store.registerParticipant({ roomCode, participantId: alice, participantToken: 'a'.repeat(48) });
    await store.touchRoom(roomCode, 120);
    assert.ok((await redis.ttl(`inflix:ai:v1:room:${roomCode}:shared`)) > 60);
    assert.ok((await redis.ttl(`inflix:ai:v1:room:${roomCode}:visibility`)) > 60);
    assert.ok((await redis.ttl(`inflix:ai:v1:room:${roomCode}:identity`)) > 60);
  } finally {
    await redis.quit();
  }
});

test('Redis participant registration supports an already-held room lock', async () => {
  const { store, redis } = await setup();
  try {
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
  } finally {
    await redis.quit();
  }
});

test('Redis stores message history as an append-only list, not an ever-growing session JSON value', async () => {
  const { store, redis } = await setup();
  try {
    await store.getOrCreateSession({ roomCode, mode: 'shared' });
    for (let index = 0; index < 40; index += 1) {
      await store.appendMessage({
        roomCode, mode: 'shared', authorParticipantId: alice,
        role: 'user', content: `List-backed message ${index}`,
      });
    }
    const key = `inflix:ai:v1:room:${roomCode}:shared`;
    const metadata = JSON.parse(await redis.get(key));
    assert.equal(Object.hasOwn(metadata, 'messages'), false);
    assert.equal(await redis.llen(`${key}:messages`), 40);
    const restored = await store.getSession({ roomCode, mode: 'shared' });
    assert.equal(restored.messages.length, 40);
    assert.equal(restored.messages[0].content, 'List-backed message 0');
    assert.equal(restored.messages.at(-1).content, 'List-backed message 39');
  } finally {
    await redis.quit();
  }
});

test('legacy inline Redis histories migrate to the message list without losing messages', async () => {
  const { store, redis } = await setup();
  try {
    const key = `inflix:ai:v1:room:${roomCode}:shared`;
    const legacyMessages = [
      { id: randomUUID(), role: 'user', authorParticipantId: alice, content: 'Legacy one', attachmentIds: [], createdAt: 1 },
      { id: randomUUID(), role: 'assistant', authorParticipantId: alice, content: 'Legacy two', attachmentIds: [], createdAt: 2 },
    ];
    await redis.set(key, JSON.stringify({
      schemaVersion: 2, id: randomUUID(), roomCode, mode: 'shared',
      ownerParticipantId: null, createdAt: 1, updatedAt: 2, expiresAt: Date.now() + 60_000,
      version: 2, messages: legacyMessages,
    }), 'EX', 60);
    await redis.sadd(`inflix:ai:v1:room:${roomCode}:index`, key);
    await store.appendMessage({
      roomCode, mode: 'shared', authorParticipantId: alice,
      role: 'user', content: 'New message',
    });
    const restored = await store.getSession({ roomCode, mode: 'shared' });
    assert.deepEqual(restored.messages.map((message) => message.content), ['Legacy one', 'Legacy two', 'New message']);
    const metadata = JSON.parse(await redis.get(key));
    assert.equal(Object.hasOwn(metadata, 'messages'), false);
    assert.equal(await redis.llen(`${key}:messages`), 3);
  } finally {
    await redis.quit();
  }
});
