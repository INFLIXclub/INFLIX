import emojis from '../backend/src/reactions.json' with { type: 'json' };
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { io as connect } from 'socket.io-client';
import MockRedis from 'ioredis-mock';
import { attachRedisRooms } from '../backend/src/redisRooms.js';

const identity = (name) => ({ id: randomUUID(), token: randomUUID() + randomUUID(), name });
const emit = (socket, event, data = {}) => socket.timeout(3000).emitWithAck(event, data);
const next = (socket, event) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Missing ${event}`)), 3000);
    socket.once(event, (value) => {
      clearTimeout(timeout);
      resolve(value);
    });
  });

test('Redis shares room state and Socket.IO events across independent servers', async () => {
  const servers = [],
    clients = [],
    services = [];
  const redisUrl = `redis://127.0.0.1:6379/${Math.floor(Math.random() * 1000000)}`;
  try {
    for (let i = 0; i < 2; i++) {
      const http = createServer(),
        io = new Server(http);
      services.push(await attachRedisRooms(io, { redisUrl, RedisClass: MockRedis, graceMs: 120 }));
      await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
      servers.push({ http, io, url: `http://127.0.0.1:${http.address().port}` });
    }
    const client = async (index) => {
      const socket = connect(servers[index].url, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      });
      clients.push(socket);
      await next(socket, 'connect');
      return socket;
    };
    const host = await client(0),
      hostIdentity = identity('Advitiya');
    const created = await emit(host, 'room:create', {
      identity: hostIdentity,
      name: 'Across two servers',
    });
    assert.equal(created.ok, true, created.error);
    const guest = await client(1),
      guestIdentity = identity('Rahul');
    const joined = await emit(guest, 'room:join', {
      code: created.room.code,
      identity: guestIdentity,
    });
    assert.equal(joined.ok, true, joined.error);
    assert.equal(joined.room.participants.length, 2);
    assert.equal(JSON.stringify(joined.room).includes(hostIdentity.token), false);
    for (const emoji of emojis) {
      const incoming = next(host, 'reaction');
      assert.equal((await emit(guest, 'reaction:send', { emoji })).ok, true);
      const received = await incoming;
      assert.equal(received.emoji, emoji);
      assert.equal(received.personId, guestIdentity.id);
    }
    const share = { id: randomUUID(), active: true };
    assert.equal((await emit(guest, 'screen:set', share)).ok, false);
    assert.equal((await emit(guest, 'screen:permission', { action: 'request' })).ok, false);
    assert.equal((await emit(host, 'room:settings', { screenRequests: true })).ok, true);
    assert.equal((await emit(guest, 'screen:permission', { action: 'request' })).ok, true);
    assert.equal((await emit(host, 'screen:permission', { action: 'allow', id: guestIdentity.id })).ok, true);
    const sharing = next(host, 'room:state');
    assert.equal((await emit(guest, 'screen:set', share)).ok, true);
    assert.equal((await sharing).participants.find(p => p.id === guestIdentity.id).screenId, share.id);
    const stopped = next(guest, 'room:state');
    assert.equal((await emit(host, 'screen:set', { ...share, active: false })).ok, true);
    assert.ok((await stopped).participants.every(p => !p.screenId));
    const redis = services[0].redis;
    const originalEval = redis.eval;
    const originalSmembers = redis.smembers;
    const originalGet = redis.get;

    const calls = {
      eval: 0,
      smembers: 0,
      get: 0,
    };

    redis.eval = function (...args) {
      calls.eval++;
      return originalEval.apply(this, args);
    };

    redis.smembers = function (...args) {
      calls.smembers++;
      return originalSmembers.apply(this, args);
    };

    redis.get = function (...args) {
      calls.get++;
      return originalGet.apply(this, args);
    };

    try {
      const chat = next(guest, 'room:state');
      const sent = await emit(host, 'chat:send', {
        text: 'Hello from the other server',
      });

      assert.equal(sent.ok, true, sent.error);
      assert.equal(
        (await chat).messages.at(-1).text,
        'Hello from the other server',
      );

      console.log('Chat Redis command audit:', calls);

      assert.equal(calls.eval, 3, 'Expected three Lua executions');
      assert.equal(calls.smembers, 0, 'Unexpected separate index lookup');
      assert.equal(calls.get, 0, 'Unexpected separate room read');
    } finally {
      redis.eval = originalEval;
      redis.smembers = originalSmembers;
      redis.get = originalGet;
    }
    // A lost acknowledgment must not cause a duplicate message.
    const messageId = randomUUID();
    const payload = {
      id: messageId,
      text: 'Redis safe retry message',
    };

    const incoming = next(guest, 'room:state');
    const first = await emit(host, 'chat:send', payload);

    assert.equal(first.ok, true, first.error);
    assert.equal(first.message.id, messageId);
    assert.equal(first.message.personId, hostIdentity.id);

    const delivered = await incoming;

    assert.equal(
      delivered.messages.filter(m => m.id === messageId).length,
      1,
    );

    const retryState = next(guest, 'room:state');
    const retry = await emit(host, 'chat:send', payload);

    assert.equal(retry.ok, true, retry.error);
    assert.deepEqual(retry.message, first.message);

    assert.equal(
      (await retryState).messages.filter(m => m.id === messageId).length,
      1,
    );

    const collision = await emit(guest, 'chat:send', payload);
    assert.equal(collision.ok, false);

    const changed = await emit(host, 'chat:send', {
      id: messageId,
      text: 'Different message',
    });
    assert.equal(changed.ok, false);

    const invalid = await emit(host, 'chat:send', {
      id: 'invalid-id',
      text: 'Invalid identifier',
    });
    assert.equal(invalid.ok, false);

    const add = await emit(host, 'media:add', {
      title: 'Our movie',
      url: 'https://example.com/video.mp4',
      kind: 'video',
    });
    assert.equal(add.ok, true, add.error);
    const mediaId = (await emit(guest, 'playback:sync')).currentId;
    assert.ok(mediaId);
    const play = next(guest, 'playback:state');
    assert.equal(
      (await emit(host, 'playback:update', { mediaId, position: 91, playing: true })).ok,
      true,
    );
    assert.equal((await play).playback.position, 91);

    // Only the host adds to the queue until they give someone access; access doesn't include the remote.
    const media = { title: 'Guest pick', url: 'https://example.com/guest.mp4', kind: 'video' };
    const denied = await emit(guest, 'media:add', media);
    assert.equal(denied.ok, false);
    assert.match(denied.error, /Ask the host/);
    assert.equal(
      (await emit(guest, 'room:queue-access', { id: guestIdentity.id, allowed: true })).ok,
      false,
    );
    const granted = next(guest, 'room:state');
    assert.equal(
      (await emit(host, 'room:queue-access', { id: guestIdentity.id, allowed: true })).ok,
      true,
    );
    assert.deepEqual((await granted).queueAccess, [guestIdentity.id]);
    const renamed = next(host, 'room:state');
    assert.equal((await emit(guest, 'room:rename', { name: 'Alex Jay' })).ok, true);
    assert.equal((await renamed).participants.find(p => p.id === guestIdentity.id).name, 'Alex Jay');
    const avatarUrl = 'https://lh3.googleusercontent.com/a/guest';
    const updated = next(host, 'room:state');
    assert.equal((await emit(guest, 'room:avatar', { avatarUrl })).ok, true);
    assert.equal((await updated).participants.find(p => p.id === guestIdentity.id).avatarUrl, avatarUrl);
    const adult = { ...media, url: 'https://www.xvideos.com/embedframe/abc123' };
    assert.equal((await emit(guest, 'media:add', { ...adult, adultConfirmed: true })).ok, false);
    assert.equal((await emit(host, 'media:add', adult)).ok, false);
    assert.equal((await emit(guest, 'media:add', media)).ok, true);
    assert.equal((await emit(guest, 'playback:update', { mediaId, playing: false })).ok, false);
    assert.equal((await emit(guest, 'media:remove', { id: mediaId })).ok, false);

    // A host whose connection drops stays the host when they reconnect.
    host.disconnect();
    const dropped = await next(guest, 'room:state');
    assert.equal(dropped.hostId, hostIdentity.id);
    const back = await client(0);
    const rejoined = await emit(back, 'room:join', {
      code: created.room.code,
      identity: hostIdentity,
    });
    assert.equal(rejoined.ok, true, rejoined.error);
    assert.equal(rejoined.room.hostId, hostIdentity.id);
    assert.equal((await emit(guest, 'room:settings', { locked: true })).ok, false);
    assert.equal((await emit(back, 'room:settings', { locked: true })).ok, true);
    assert.equal(
      (await emit(guest, 'room:join', { code: created.room.code, identity: guestIdentity })).ok,
      true,
    );
    const close = next(guest, 'room:ended');
    assert.equal((await emit(back, 'room:close')).ok, true);
    assert.match((await close).message, /ended/);
  } finally {
    clients.forEach((socket) => socket.disconnect());
    for (const server of servers) await new Promise((resolve) => server.io.close(resolve));
    for (const service of services) await service.dispose();
  }
});

test('Redis rooms stay open while anyone is in them, and while something is playing', async () => {
  const http = createServer(),
    io = new Server(http);
  const redisUrl = `redis://127.0.0.1:6379/${Math.floor(Math.random() * 1000000)}`;
  const service = await attachRedisRooms(io, { redisUrl, RedisClass: MockRedis });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const clients = [];
  const client = async () => {
    const socket = connect(`http://127.0.0.1:${http.address().port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    clients.push(socket);
    await next(socket, 'connect');
    return socket;
  };
  try {
    const host = await client(),
      guest = await client();
    const { room } = await emit(host, 'room:create', { identity: identity('Asha'), name: 'One' });
    assert.equal(
      (await emit(guest, 'room:join', { code: room.code, identity: identity('Bina') })).ok,
      true,
    );
    let ended = false;
    host.on('room:ended', () => (ended = true));
    assert.equal((await emit(guest, 'room:leave')).ok, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(ended, false);
    assert.equal((await emit(host, 'playback:sync')).ok, true);

    // Left empty with something playing: kept, and whoever returns first hosts it.
    await emit(host, 'room:settings', { locked: true });
    await emit(host, 'media:add', {
      title: 'Our movie',
      url: 'https://example.com/video.mp4',
      kind: 'video',
    });
    const mediaId = (await emit(host, 'playback:sync')).currentId;
    assert.equal((await emit(host, 'playback:update', { mediaId, playing: true })).ok, true);
    assert.equal((await emit(host, 'room:leave')).ok, true);
    const bina = identity('Bina');
    const back = await emit(guest, 'room:join', { code: room.code, identity: bina });
    assert.equal(back.ok, true, back.error);
    assert.equal(back.room.hostId, bina.id);
    assert.equal(back.room.playback.playing, true);

    // Left empty with nothing playing: gone.
    assert.equal((await emit(guest, 'playback:update', { mediaId, playing: false })).ok, true);
    assert.equal((await emit(guest, 'room:leave')).ok, true);
    const gone = await emit(guest, 'room:join', { code: room.code, identity: bina });
    assert.equal(gone.ok, false);
    assert.match(gone.error, /could not be found/);
  } finally {
    clients.forEach((socket) => socket.disconnect());
    await new Promise((resolve) => io.close(resolve));
    await service.dispose();
  }
});


test('Redis rejects a mutation after its room lock ownership is lost', async () => {
  const http = createServer();
  const io = new Server(http);
  const redisUrl = `redis://127.0.0.1:6379/${Math.floor(Math.random() * 1000000)}`;
  const service = await attachRedisRooms(io, {
    redisUrl,
    RedisClass: MockRedis,
  });

  let host;
  let originalEval;

  try {
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));

    host = connect(`http://127.0.0.1:${http.address().port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });

    await next(host, 'connect');

    const created = await emit(host, 'room:create', {
      identity: identity('Host'),
      name: 'Lock ownership test',
    });

    assert.equal(created.ok, true, created.error);

    const code = created.room.code;
    const roomKey = `inflix:room:${code}`;
    const lockKey = `inflix:lock:${code}`;
    const replacementToken = randomUUID();

    originalEval = service.redis.eval.bind(service.redis);
    let replaced = false;

    service.redis.eval = async (script, ...args) => {
      if (
        !replaced &&
        args[0] === 3 &&
        args[1] === lockKey &&
        script.includes("ARGV[2] == '1'")
      ) {
        replaced = true;

        await service.redis.set(
          lockKey,
          replacementToken,
          'PX',
          3000,
        );

        const newerRoom = JSON.parse(
          await service.redis.get(roomKey)
        );

        newerRoom.name = 'Newer authoritative state';

        await service.redis.set(
          roomKey,
          JSON.stringify(newerRoom),
          'EX',
          21600,
        );
      }

      return originalEval(script, ...args);
    };

    const response = await emit(host, 'chat:send', {
      text: 'Stale mutation must not persist',
    });

    assert.equal(replaced, true);
    assert.equal(response.ok, false);
    assert.match(response.error, /busy/i);

    const stored = JSON.parse(
      await service.redis.get(roomKey)
    );

    assert.equal(stored.name, 'Newer authoritative state');

    assert.equal(
      stored.messages.some(
        message => message.text === 'Stale mutation must not persist'
      ),
      false,
    );

    assert.equal(
      await service.redis.get(lockKey),
      replacementToken,
    );

    service.redis.eval = originalEval;

    await service.redis.del(lockKey);

    const recovered = await emit(host, 'chat:send', {
      text: 'Valid mutation after recovery',
    });

    assert.equal(recovered.ok, true, recovered.error);

    assert.equal((await emit(host, 'room:close')).ok, true);
  } finally {
    if (originalEval) service.redis.eval = originalEval;
    host?.disconnect();
    await new Promise(resolve => io.close(resolve));
    await service.dispose();
  }
});

test('Redis room creation rate limiter enforces limits and repairs missing expiration', async () => {
  const http = createServer();
  const io = new Server(http);
  const redisUrl = `redis://127.0.0.1:6379/${Math.floor(Math.random() * 1000000)}`;

  const service = await attachRedisRooms(io, {
    redisUrl,
    RedisClass: MockRedis,
  });

  let host;
  let rateKey;

  try {
    await new Promise(resolve =>
      http.listen(0, '127.0.0.1', resolve)
    );

    host = connect(`http://127.0.0.1:${http.address().port}`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });

    await next(host, 'connect');

    const serverSocket = io.sockets.sockets.get(host.id);

    assert.ok(serverSocket);

    rateKey = `inflix:create:${serverSocket.handshake.address}`;

    await service.redis.del(rateKey);

    const hostIdentity = identity('Host');

    const create = () => emit(host, 'room:create', {
      identity: hostIdentity,
      name: 'Rate limiter regression',
    });

    // First creation must establish an expiring counter.
    const first = await create();

    assert.equal(first.ok, true, first.error);
    assert.equal(Number(await service.redis.get(rateKey)), 1);

    const initialTtl = await service.redis.ttl(rateKey);

    assert.ok(initialTtl > 0 && initialTtl <= 60);

    assert.equal((await emit(host, 'room:close')).ok, true);

    // The twelfth creation remains permitted.
    await service.redis.set(rateKey, '11', 'EX', 30);

    const twelfth = await create();

    assert.equal(twelfth.ok, true, twelfth.error);
    assert.equal(Number(await service.redis.get(rateKey)), 12);
    assert.ok(await service.redis.ttl(rateKey) <= 30);

    assert.equal((await emit(host, 'room:close')).ok, true);

    // The thirteenth creation must be rejected.
    const rejected = await create();

    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /wait a minute/i);
    assert.equal(Number(await service.redis.get(rateKey)), 13);

    // Repair a legacy counter that has no expiration.
    await service.redis.set(rateKey, '12');

    assert.equal(await service.redis.ttl(rateKey), -1);

    const repaired = await create();

    assert.equal(repaired.ok, false);
    assert.match(repaired.error, /wait a minute/i);

    const repairedTtl = await service.redis.ttl(rateKey);

    assert.ok(repairedTtl > 0 && repairedTtl <= 60);

    // Simulate expiration and verify creation recovers.
    await service.redis.del(rateKey);

    const recovered = await create();

    assert.equal(recovered.ok, true, recovered.error);
    assert.equal(Number(await service.redis.get(rateKey)), 1);

    assert.equal((await emit(host, 'room:close')).ok, true);
  } finally {
    if (rateKey) await service.redis.del(rateKey);
    host?.disconnect();
    await new Promise(resolve => io.close(resolve));
    await service.dispose();
  }
});

test('Redis recovers stale membership across independent servers', async () => {
  const servers = [];
  const clients = [];
  const services = [];

  const redisUrl = `redis://127.0.0.1:6379/${Math.floor(Math.random() * 1000000)}`;

  try {
    for (let i = 0; i < 2; i++) {
      const http = createServer();
      const io = new Server(http);

      services.push(await attachRedisRooms(io, {
        redisUrl,
        RedisClass: MockRedis,
      }));

      await new Promise(resolve =>
        http.listen(0, '127.0.0.1', resolve)
      );

      servers.push({
        io,
        url: `http://127.0.0.1:${http.address().port}`,
      });
    }

    const client = async index => {
      const socket = connect(servers[index].url, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      });

      clients.push(socket);
      await next(socket, 'connect');

      return socket;
    };

    const host = await client(0);
    const guest = await client(1);

    const hostIdentity = identity('Host');
    const guestIdentity = identity('Guest');

    const create = (socket, user) => emit(socket, 'room:create', {
      identity: user,
      name: 'Membership recovery',
    });

    const original = await create(host, hostIdentity);

    assert.equal(original.ok, true, original.error);

    const code = original.room.code;

    const joined = await emit(guest, 'room:join', {
      code,
      identity: guestIdentity,
    });

    assert.equal(joined.ok, true, joined.error);

    // Valid membership must prevent creating another room.
    const blocked = await create(guest, guestIdentity);

    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /leave your current room/i);

    // Remove a participant connected to another server.
    const kicked = next(guest, 'room:ended');

    assert.equal((await emit(host, 'room:kick', {
      id: guestIdentity.id,
    })).ok, true);

    await kicked;

    const guestRoom = await create(guest, guestIdentity);

    assert.equal(guestRoom.ok, true, guestRoom.error);
    assert.equal((await emit(guest, 'room:close')).ok, true);

    // Replace the host connection from another server.
    const replacement = await client(1);
    const replaced = next(host, 'room:ended');

    const restored = await emit(replacement, 'room:join', {
      code,
      identity: hostIdentity,
    });

    assert.equal(restored.ok, true, restored.error);

    await replaced;

    const oldConnectionRoom = await create(host, hostIdentity);

    assert.equal(
      oldConnectionRoom.ok,
      true,
      oldConnectionRoom.error,
    );

    assert.equal((await emit(host, 'room:close')).ok, true);

    // Join another room after a previous room was closed.
    const rejoined = await emit(guest, 'room:join', {
      code,
      identity: identity('Returning guest'),
    });

    assert.equal(rejoined.ok, true, rejoined.error);

    const ended = next(guest, 'room:ended');

    assert.equal(
      (await emit(replacement, 'room:close')).ok,
      true,
    );

    await ended;

    const recovered = await create(guest, guestIdentity);

    assert.equal(recovered.ok, true, recovered.error);
    assert.equal((await emit(guest, 'room:close')).ok, true);
  } finally {
    for (const socket of clients) socket.disconnect();

    await Promise.all(
      servers.map(({ io }) =>
        new Promise(resolve => io.close(resolve))
      )
    );

    await Promise.all(
      services.map(service => service.dispose())
    );
  }
});
