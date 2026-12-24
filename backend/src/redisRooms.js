import { roomReaction } from './reaction.js';
import { queuePoster } from './queuePoster.js';
import { randomBytes, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { z } from 'zod/v3';
import {
  EMPTY_MS,
  MAX_MESSAGES,
  STATE_MESSAGES,
  avatarSchema,
  callSchema,
  deniedMessage,
  fileSignalSchema,
  applySettings,
  screenPermission,
  relayScreen,
  screenOwner,
  updateScreen,
  permitted,
  positionAt,
  roomMedia,
} from './rooms.js';
import { deleteUploads, droppedUploads, sameSecret } from './uploads.js';
import { createAiSessionStore } from './ai/sessions.js';
import { cleanupAiRoom } from './ai/cleanup.js';

const identitySchema = z.object({
  id: z.string().uuid(),
  token: z.string().min(32).max(128),
  name: z.string().trim().min(1).max(40),
});
const codeSchema = z.string().regex(/^[A-Z2-9]{6}$/);
const key = (code) => `inflix:room:${code}`;
const lockKey = (code) => `inflix:lock:${code}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getRoomMember(redis, code, id, token) {
  if (!codeSchema.safeParse(code).success || typeof id !== 'string') return null;
  const json = await redis.get(key(code));
  const person = json ? JSON.parse(json).people[id] : null;

  if (!person || !sameSecret(person.token, token)) return null;

  return { id: person.id, name: person.name };
}

export async function isRoomMember(redis, code, id, token) {
  return !!(await getRoomMember(redis, code, id, token));
}

export async function attachRedisRooms(
  io,
  {
    redisUrl = process.env.REDIS_URL || process.env.KV_URL,
    graceMs = 90_000,
    callGraceMs = 15_000,
    emptyMs = EMPTY_MS,
    RedisClass = Redis,
  } = {},
) {
  if (!redisUrl) throw new Error('REDIS_URL or KV_URL is required for shared rooms.');
  const redis = new RedisClass(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 10_000 });
  let subscriber;

  try {
    subscriber = redis.duplicate();
    await Promise.all([redis.ping(), subscriber.ping()]);
  } catch (error) {
    redis.disconnect();
    subscriber?.disconnect();
    throw error;
  }
  const aiSessions = createAiSessionStore(redis, {
    ttlSeconds: Math.ceil(emptyMs / 1000),
    getRoomTtlSeconds: async (roomCode) => redis.ttl(key(roomCode)),
  });
  io.adapter(createAdapter(redis, subscriber));
  const timers = new Map();
  const pendingOperations = new Set();
  let disposing = false;

  function track(operation) {
    pendingOperations.add(operation);

    const remove = () => pendingOperations.delete(operation);
    operation.then(remove, remove);

    return operation;
  }
  const read = async (code) => {
    const json = await redis.get(key(code));
    return json ? JSON.parse(json) : null;
  };
  const snapshot = (room, full = false) => ({
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    locked: room.locked,
    everyoneControls: room.everyoneControls,
    screenRequests: room.screenRequests === true,
    queueAccess: room.queueAccess ?? [],
    participants: Object.values(room.people).map(
      ({ token, socketId, offlineSince, ...person }) => person,
    ),
    messages: full ? room.messages : room.messages.slice(-STATE_MESSAGES),
    playlist: room.playlist,
    currentId: room.currentId,
    playback: room.playback,
    serverTime: Date.now(),
  });
  const broadcast = (room) => io.to(room.code).emit('room:state', snapshot(room));
  const system = (room, text) => {
    room.messages.push({ id: randomUUID(), name: 'inflix', text, at: Date.now(), system: true });
    room.messages = room.messages.slice(-MAX_MESSAGES);
  };
  const remove = (room, id) => {
    const person = room.people[id];
    if (!person) return;
    delete room.people[id];
    room.queueAccess = (room.queueAccess ?? []).filter((p) => p !== id);
    system(room, `${person.name} left the room.`);
    const left = Object.keys(room.people).length;
    if (room.hostId === id && left) {
      room.hostId =
        Object.values(room.people).find((p) => p.online)?.id || Object.keys(room.people)[0];
      system(room, `${room.people[room.hostId].name} is now the host.`);
    }
  };
  const prune = (room) => {
    for (const person of Object.values(room.people)) {
      if (person.online || !person.offlineSince) continue;
      const away = Date.now() - person.offlineSince;
      if (away >= graceMs) remove(room, person.id);
      // If they don't come back quickly (e.g. closed the tab), they're no longer in the call.
      else if (away >= callGraceMs)
        Object.assign(person, { inCall: false, mic: false, camera: false });
    }
  };
  async function mutate(code, handler) {
    const token = randomUUID();
    const deadline = Date.now() + 2000;
    let acquired = false;
    let roomJson = null;

    // Acquire the room lock and retrieve its state in one round trip.
    for (let i = 0; i < 100 && Date.now() < deadline; i++) {
      const response = await redis.eval(
        `local locked = redis.call(
          'set', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX'
        )
        if not locked then
          return {0, ''}
        end
        return {1, redis.call('get', KEYS[2]) or ''}`,
        2,
        lockKey(code),
        key(code),
        token,
        '3000',
      );

      if (Number(response[0]) === 1) {
        acquired = true;
        roomJson = response[1];
        break;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(remaining, 20 + Math.random() * 20));
    }

    if (!acquired) throw new Error('This room is busy. Please try again.');
    let result,
      dropped = [],
      roomDeleted = false,
      lockReleased = false;
    try {
      const room = roomJson ? JSON.parse(roomJson) : null;
      if (!room)
        throw new Error('That room could not be found. Check the code or create a new one.');
      prune(room);
      const before = [...room.playlist];
      const value = await handler(room);
      // A room is never closed while anyone is in it. Once everyone has gone it is deleted
      // (with its uploads), unless something is still playing: then it is kept for a while,
      // so people whose connections dropped (locked phones, say) find it again.
      const people = Object.keys(room.people).length;
      const open = !room.closed && (people > 0 || room.playback.playing);
      roomDeleted = !open;
      const ttl = people ? 6 * 3600 : Math.ceil(emptyMs / 1000);

      // Persist only while this mutation still owns the room lock.
      const response = await redis.eval(
        `if redis.call('get', KEYS[1]) ~= ARGV[1] then
          return {0, {}}
        end

        if ARGV[2] == '1' then
          redis.call('set', KEYS[2], ARGV[3], 'EX', ARGV[4])
          local indexed = redis.pcall('smembers', KEYS[3])
          if indexed.err then
            return {1, {}, 0}
          end
          return {1, indexed, 1}
        else
          redis.call('del', KEYS[2])
        end

        return {1, {}, 0}`,
        3,
        lockKey(code),
        key(code),
        aiSessions.roomSessionIndexKey(code),
        token,
        open ? '1' : '0',
        open ? JSON.stringify(room) : '',
        String(ttl),
      );

      const committed = response[0];
      const indexedSessions =
        Number(response[2]) === 1 && Array.isArray(response[1])
          ? response[1]
          : undefined;

      if (Number(committed) !== 1)
        throw new Error('This room is busy. Please try again.');
      if (open) {
        try {
          const refreshed = await aiSessions.touchRoom(
            code,
            ttl,
            { token, release: true, indexedSessions },
          );
          lockReleased = Number(refreshed) === 1;
        } catch (error) {
          console.error('Could not refresh AI room retention:', error);
        }
      }
      dropped = droppedUploads(before, open ? room.playlist : []);
      result = { value, room };
    } finally {
      if (!lockReleased) {
        await redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          lockKey(code),
          token,
        );
      }
    }
    if (roomDeleted) {
      try {
        await cleanupAiRoom(code, aiSessions);
      } catch (error) {
        console.error('Could not clean up room AI data:', error);
      }
    }

    await deleteUploads(dropped);
    return result;
  }
  io.on('connection', (socket) => {
    let windowStart = Date.now(),
      count = 0,
      signals = 0,
      signalQueue = Promise.resolve();
    const event = (name, handler) =>
      socket.on(name, (data, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};

        if (disposing) {
          reply({
            ok: false,
            error: 'Service temporarily unavailable.',
          });
          return;
        }

        const run = async () => {
          try {
            if (Date.now() - windowStart > 10_000) {
              windowStart = Date.now();
              count = 0;
              signals = 0;
            }
            // Connection setup sends a burst of ICE candidates per peer, so it gets its own budget.
            if (name.endsWith(':signal') ? ++signals > 800 : ++count > 140)
              throw new Error('A little too fast. Please try again in a moment.');
            const result = await handler(data);
            reply({ ok: true, ...result });
          } catch (error) {
            reply({
              ok: false,
              error:
                error instanceof z.ZodError
                  ? 'Please check your details and try again.'
                  : error.message || 'Something went wrong.',
            });
          }
        };
        // Relay signals in the order they were sent; WebRTC negotiation depends on it.
        if (name.endsWith(':signal')) {
          signalQueue = track(signalQueue.then(run));
        } else {
          track(run());
        }
      });
    // Recover stale socket membership using authoritative room state.
    const ensureAvailable = async (nextCode = null) => {
      const membership = socket.data;
      const { code, personId } = membership;

      if (!code || code === nextCode) return;

      const room = await read(code);

      if (socket.data !== membership) {
        throw new Error('Your room membership changed. Please try again.');
      }

      if (
        room &&
        !room.closed &&
        room.people[personId]?.socketId === socket.id
      ) {
        throw new Error('Leave your current room first.');
      }

      await socket.leave(code);

      if (socket.data !== membership) {
        throw new Error('Your room membership changed. Please try again.');
      }

      socket.data = {};
    };

    const current = async (need) => {
      const code = socket.data.code,
        id = socket.data.personId;
      if (!code || !id) throw new Error('Join a room to continue.');
      const room = await read(code);
      if (!room || room.people[id]?.socketId !== socket.id)
        throw new Error('Join a room to continue.');
      if (!permitted(room, id, need)) throw new Error(deniedMessage(need));
      return room;
    };
    const change = async (handler, { need, broadcastState = true } = {}) => {
      const code = socket.data.code,
        id = socket.data.personId;
      if (!code || !id) throw new Error('Join a room to continue.');

      const { value, room } = await mutate(code, (room) => {
        if (
          socket.data.code !== code ||
          socket.data.personId !== id ||
          room.people[id]?.socketId !== socket.id
        )
          throw new Error('Join a room to continue.');
        if (!permitted(room, id, need)) throw new Error(deniedMessage(need));
        return handler(room);
      });
      if (broadcastState && Object.keys(room.people).length) broadcast(room);
      return { value, room };
    };
    event('room:create', async (data) => {
      const input = z
        .object({ identity: identitySchema, name: z.string().trim().min(1).max(48) })
        .parse(data);
      await ensureAvailable();
      const rateKey = `inflix:create:${socket.handshake.address}`;
      const total = Number(await redis.eval(
        `local count = redis.call('incr', KEYS[1])
        if count == 1 or redis.call('ttl', KEYS[1]) == -1 then
          redis.call('expire', KEYS[1], ARGV[1])
        end
        return count`,
        1,
        rateKey,
        '60',
      ));
      if (total > 12) throw new Error('Please wait a minute before creating another room.');
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let room;
      for (let i = 0; i < 8; i++) {
        const code = [...randomBytes(6)].map((n) => alphabet[n % alphabet.length]).join('');
        const candidate = {
          code,
          name: input.name,
          hostId: input.identity.id,
          locked: false,
          everyoneControls: false,
          screenRequests: false,
          queueAccess: [],
          people: {
            [input.identity.id]: {
              ...input.identity,
              socketId: socket.id,
              online: true,
              mic: false,
              camera: false,
              inCall: false,
            },
          },
          banned: [],
          playlist: [],
          currentId: null,
          playback: { position: 0, playing: false, rate: 1, updatedAt: Date.now() },
          messages: [],
        };
        system(candidate, `${input.identity.name} joined. Make yourself at home!`);
        if (
          (await redis.set(key(code), JSON.stringify(candidate), 'EX', 6 * 3600, 'NX')) === 'OK'
        ) {
          room = candidate;
          break;
        }
      }
      if (!room) throw new Error('Could not create a room. Please try again.');
      try {
        await aiSessions.registerParticipant({
          roomCode: room.code,
          participantId: input.identity.id,
          participantToken: input.identity.token,
          existingParticipant: false,
        });
      } catch (error) {
        await redis.del(key(room.code));
        await cleanupAiRoom(room.code, aiSessions).catch(() => {});
        throw error;
      }
      socket.data = { code: room.code, personId: input.identity.id };
      await socket.join(room.code);
      broadcast(room);
      return { room: snapshot(room, true) };
    });
    event('room:join', async (data) => {
      const input = z
        .object({ code: codeSchema, identity: identitySchema, call: callSchema })
        .parse(data);
      await ensureAvailable(input.code);
      const identityStatus = await aiSessions.verifyParticipantIdentity({
        roomCode: input.code,
        participantId: input.identity.id,
        participantToken: input.identity.token,
      });
      if (identityStatus === false) {
        throw new Error('This room identity is already registered to another session.');
      }

      const { value: joinState, room } = await aiSessions.withRoomLock(input.code, async () => {
        const result = await mutate(input.code, (room) => {
          const existing = room.people[input.identity.id];
          if (existing && !sameSecret(existing.token, input.identity.token))
            throw new Error('This session could not be restored. Please open a new tab.');
          if (room.banned.includes(input.identity.id))
            throw new Error('You were removed from this room.');
          // Everyone had left a room that was still playing: whoever returns first hosts it.
          const empty = !Object.keys(room.people).length;
          if (room.locked && !existing && !empty)
            throw new Error('This room is locked. Ask the host to unlock it.');
          if (Object.keys(room.people).length >= 8 && !existing)
            throw new Error('This room is full (8 people).');
          if (empty) room.hostId = input.identity.id;
          const oldId = existing?.socketId;
          const previousPerson = existing ? { ...existing } : null;
          room.people[input.identity.id] = {
            ...input.identity,
            socketId: socket.id,
            online: true,
            ...input.call,
          };
          if (!existing) system(room, `${input.identity.name} joined. Make yourself at home!`);
          return { oldSocketId: oldId, existingParticipant: Boolean(existing), previousPerson };
        });

        try {
          await aiSessions.registerParticipant({
            roomCode: input.code,
            participantId: input.identity.id,
            participantToken: input.identity.token,
            existingParticipant: result.value.existingParticipant,
            lockHeld: true,
          });
        } catch (error) {
          try {
            await mutate(input.code, (currentRoom) => {
              const current = currentRoom.people[input.identity.id];
              if (current?.socketId === socket.id) {
                if (result.value.previousPerson) currentRoom.people[input.identity.id] = result.value.previousPerson;
                else delete currentRoom.people[input.identity.id];
                if (!result.value.previousPerson && currentRoom.hostId === input.identity.id) {
                  currentRoom.hostId = Object.keys(currentRoom.people)[0] || null;
                }
              }
              return null;
            });
          } catch (rollbackError) {
            console.error('Could not roll back a failed AI identity registration:', rollbackError);
          }
          throw error;
        }
        return result;
      });
      const oldSocketId = joinState.oldSocketId;
      if (oldSocketId && oldSocketId !== socket.id) {
        io.to(oldSocketId).emit('room:ended', {
          message: 'Your session was opened in another tab.',
        });
        io.in(oldSocketId).socketsLeave(input.code);
      }
      socket.data = { code: input.code, personId: input.identity.id };
      await socket.join(input.code);
      broadcast(room);
      return { room: snapshot(room, true) };
    });
    event('room:leave', async () => {
      // Leave the broadcast first, so the room's update about this doesn't reach the leaver.
      await socket.leave(socket.data.code);
      const { room } = await change((room) => remove(room, socket.data.personId), {
        broadcastState: false,
      });
      socket.data = {};
      if (Object.keys(room.people).length) broadcast(room);
    });
    event('room:avatar', async (data) => {
      const avatarUrl = avatarSchema.parse(data?.avatarUrl);
      await change((room) => {
        room.people[socket.data.personId].avatarUrl = avatarUrl;
      });
    });

    event('room:rename', async (data) => {
      const name = identitySchema.shape.name.parse(data?.name);
      await change((room) => {
        room.people[socket.data.personId].name = name;
      });
    });

    event('room:settings', async (data) => {
      const input = z
        .object({
          locked: z.boolean().optional(),
          everyoneControls: z.boolean().optional(),
          screenRequests: z.boolean().optional(),
          name: z.string().trim().min(1).max(48).optional(),
        })
        .parse(data);
      await change((room) => applySettings(room, input), { need: 'host' });
    });
    event('room:transfer', async (data) => {
      await change(
        (room) => {
          if (!room.people[data.id]?.online) throw new Error('That person is not connected.');
          room.hostId = data.id;
          system(room, `${room.people[data.id].name} is now the host.`);
        },
        { need: 'host' },
      );
    });
    event('room:queue-access', async (data) => {
      const input = z.object({ id: z.string().uuid(), allowed: z.boolean() }).parse(data);
      await change(
        (room) => {
          const person = room.people[input.id];
          if (!person) throw new Error('That person has already left.');
          room.queueAccess = (room.queueAccess ?? []).filter((id) => id !== input.id);
          if (input.allowed) room.queueAccess.push(input.id);
          system(
            room,
            input.allowed
              ? `${person.name} can now add to the queue.`
              : `${person.name} can no longer add to the queue.`,
          );
        },
        { need: 'host' },
      );
    });
    event('room:kick', async (data) => {
      const { value: target, room } = await change(
        (room) => {
          if (data.id === room.hostId) throw new Error('You cannot remove yourself.');
          const person = room.people[data.id];
          if (!person) throw new Error('That person has already left.');
          room.banned.push(data.id);
          remove(room, data.id);
          return person.socketId;
        },
        { need: 'host', broadcastState: false },
      );
      io.to(target).emit('room:ended', { message: 'The host removed you from this room.' });
      io.in(target).socketsLeave(room.code);
      if (Object.keys(room.people).length) broadcast(room);
    });
    event('room:close', async () => {
      const { room } = await change(
        (room) => {
          room.closed = true;
        },
        { need: 'host', broadcastState: false },
      );
      io.to(room.code).emit('room:ended', {
        message: 'The host ended this watch party. See you next time!',
      });
      io.in(room.code).socketsLeave(room.code);
    });
    event('chat:send', async (data) => {
      const input = z.object({
        text: z.string().trim().min(1).max(1500),
        id: z.string().uuid().optional(),
        roomCode: z.string().min(1).max(16).optional(),
        personId: z.string().min(1).max(64).optional(),
      }).parse(data);

      const { value: message } = await change((room) => {
        const person = room.people[socket.data.personId];

        if (
          (input.roomCode && input.roomCode !== room.code) ||
          (input.personId && input.personId !== person.id)
        ) {
          throw new Error('Your room membership changed.');
        }
        const id = input.id || randomUUID();
        const existing = room.messages.find((message) => message.id === id);

        if (existing) {
          if (
            existing.system ||
            existing.personId !== person.id ||
            existing.text !== input.text
          ) {
            throw new Error('Invalid message identifier.');
          }
          return existing;
        }

        const message = {
          id,
          personId: person.id,
          name: person.name,
          text: input.text,
          at: Date.now(),
        };

        room.messages.push(message);
        room.messages = room.messages.slice(-MAX_MESSAGES);
        return message;
      });

      return { message };
    });
    event('reaction:send', async (data) => {
      const room = await current();
      const personId = socket.data.personId;
      const person = room.people[personId];
      io.to(room.code).emit('reaction', roomReaction(data, personId, person.name));
    });
    event('media:poster', async (data) => queuePoster(await current(), data?.id));
    event('media:add', async (data) => {
      await change(
        (room) => {
          if (room.playlist.length >= 40)
            throw new Error('Your queue is full. Remove an item first.');
          const media = roomMedia(room, socket.data.personId, data);
          room.playlist.push(media);
          if (!room.currentId) {
            room.currentId = media.id;
            room.playback = { position: 0, playing: false, rate: 1, updatedAt: Date.now() };
          }
        },
        { need: 'add' },
      );
    });
    event('media:select', async (data) => {
      await change(
        (room) => {
          if (screenOwner(room)) throw new Error('Stop sharing before changing the current video.');
          if (!room.playlist.some((m) => m.id === data.id))
            throw new Error('That item is no longer in the queue.');
          room.currentId = data.id;
          room.playback = { position: 0, playing: false, rate: 1, updatedAt: Date.now() };
        },
        { need: 'control' },
      );
    });
    event('media:remove', async (data) => {
      await change(
        (room) => {
          if (screenOwner(room) && room.currentId === data?.id) throw new Error('Stop sharing before changing the current video.');
          room.playlist = room.playlist.filter((m) => m.id !== data.id);
          if (room.currentId === data.id) {
            room.currentId = room.playlist[0]?.id || null;
            room.playback = { position: 0, playing: false, rate: 1, updatedAt: Date.now() };
          }
        },
        { need: 'control' },
      );
    });
    event('playback:update', async (data) => {
      const input = z
        .object({
          mediaId: z.string().uuid(),
          playing: z.boolean().optional(),
          position: z.number().finite().min(0).max(864000).optional(),
          rate: z.number().min(0.25).max(2).optional(),
        })
        .parse(data);
      const { room } = await change(
        (room) => {
          if (screenOwner(room)) throw new Error('Stop screen sharing before resuming playback.');
          if (!room.currentId || input.mediaId !== room.currentId)
            throw new Error('The media has changed. Try again.');
          room.playback = {
            playing: input.playing ?? room.playback.playing,
            position: input.position ?? positionAt(room.playback),
            rate: input.rate ?? room.playback.rate,
            updatedAt: Date.now(),
          };
        },
        { need: 'control', broadcastState: false },
      );
      const confirmed = {
        playback: room.playback,
        currentId: room.currentId,
        serverTime: Date.now(),
      };

      io.to(room.code).emit('playback:state', confirmed);

      return confirmed;
    });
    event('playback:sync', async () => {
      const room = await current();
      return { playback: room.playback, currentId: room.currentId, serverTime: Date.now() };
    });
    event('call:status', async (data) => {
      const status = z
        .object({ inCall: z.boolean(), mic: z.boolean(), camera: z.boolean() })
        .parse(data);
      await change((room) =>
        Object.assign(
          room.people[socket.data.personId],
          status.inCall ? status : { inCall: false, mic: false, camera: false },
        ),
      );
    });
    event('call:signal', async (data) => {
      const input = z
        .object({
          to: z.string().uuid(),
          description: z
            .object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(65536) })
            .optional(),
          candidate: z.record(z.unknown()).optional(),
        })
        .parse(data);
      const room = await current(),
        target = room.people[input.to];
      if (!room.people[socket.data.personId].inCall || !target?.online || !target.inCall)
        throw new Error('That person is not in the call.');
      io.to(target.socketId).emit('call:signal', {
        from: socket.data.personId,
        description: input.description,
        candidate: input.candidate,
      });
    });
    event('screen:permission', async (data) => {
      await change(room => screenPermission(room, room.people[socket.data.personId], data));
    });
    event('screen:set', async (data) => {
      await change(room => updateScreen(room, room.people[socket.data.personId], data));
    });
    event('screen:signal', async (data) => {
      relayScreen(io, await current(), socket.data.personId, data);
    });
    event('file:signal', async (data) => {
      const { to, ...signal } = fileSignalSchema.parse(data);
      const room = await current(),
        target = room.people[to];
      if (!target?.online || to === socket.data.personId)
        throw new Error('That person isn’t here right now.');
      io.to(target.socketId).emit('file:signal', { from: socket.data.personId, ...signal });
    });
    event('clock:ping', () => ({ serverTime: Date.now() }));
    socket.on('disconnect', () => track((async () => {
      const code = socket.data.code,
        id = socket.data.personId;
      if (!code || !id) return;
      try {
        const { room } = await mutate(code, (room) => {
          const person = room.people[id];
          if (!person || person.socketId !== socket.id) return;
          // Call status is kept: the call is peer-to-peer and survives a brief reconnect.
          delete person.screenId;
          delete person.screenPermission;
          Object.assign(person, { online: false, offlineSince: Date.now() });
          // The host keeps hosting while reconnecting; it passes on only if they leave for good.
        });
        if (Object.keys(room.people).length) broadcast(room);
        if (disposing) return;

        for (const [name, ms] of [
          [socket.id, graceMs],
          [`${socket.id}:call`, callGraceMs],
        ]) {
          const timer = setTimeout(() => track((async () => {
            timers.delete(name);
            try {
              const { room } = await mutate(code, (room) => prune(room));
              if (Object.keys(room.people).length) broadcast(room);
            } catch {
              /* room closed */
            }
          })()), ms);
          timer.unref();
          timers.set(name, timer);
        }
      } catch (error) {
        if (!String(error?.message).includes('room could not be found'))
          console.error('Could not save disconnected room state:', error);
      }
    })()));
  });
  return {
    redis,
    subscriber,
    aiSessions,
    async dispose() {
      disposing = true;

      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();

      while (pendingOperations.size) {
        await Promise.allSettled([...pendingOperations]);
      }

      await Promise.all([redis.quit(), subscriber.quit()]);
    },
  };
}
