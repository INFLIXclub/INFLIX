import Redis from 'ioredis';
import { createAiSessionStore } from './sessions.js';
import { getRoomMember } from '../redisRooms.js';
import { withRedisAiRoomLock } from './redisLock.js';

let contextPromise;

export function getServerlessAiContext() {
  if (!contextPromise) {
    contextPromise = (async () => {
      const redisUrl = process.env.REDIS_URL || process.env.KV_URL;
      if (!redisUrl) throw new Error('REDIS_URL or KV_URL is required for Shared AI.');
      const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 10_000 });
      await redis.ping();
      const sessions = createAiSessionStore(redis, {
        ttlSeconds: 6 * 60 * 60,
        getRoomTtlSeconds: (roomCode) => redis.ttl(`inflix:room:${roomCode}`),
      });
      return {
        redis,
        sessions,
        verifyRoomMember: (roomCode, participantId, token) =>
          getRoomMember(redis, roomCode, participantId, token),
        withRoomLock: (roomCode, callback) => withRedisAiRoomLock(redis, roomCode, callback),
      };
    })().catch((error) => {
      contextPromise = null;
      throw error;
    });
  }
  return contextPromise;
}