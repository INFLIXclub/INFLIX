import { del } from '@vercel/blob';
import { privateAttachments } from './privateAttachments.js';

export async function deleteAiAttachmentRecords(records = []) {
  const unique = new Map();
  for (const item of records) {
    if (!item || typeof item.roomCode !== 'string' || typeof item.id !== 'string') continue;
    const key = `${item.mode}:${item.roomCode}:${item.participantId || ''}:${item.id}`;
    unique.set(key, item);
  }

  const failures = [];
  await Promise.all([...unique.values()].map(async (item) => {
    try {
      if (/^https:\/\//i.test(item.id)) {
        const url = new URL(item.id);
        if (!url.hostname.endsWith('.blob.vercel-storage.com') || !url.pathname.includes(`/ai/rooms/${item.roomCode}/`)) {
          throw new Error('Refusing to delete a non-INFLIX legacy image URL.');
        }
        const token = process.env.BLOB_READ_WRITE_TOKEN;
        if (!token) throw new Error('Legacy public AI image cleanup requires BLOB_READ_WRITE_TOKEN.');
        await del(item.id, { token });
      } else {
        await privateAttachments.remove({
          roomCode: item.roomCode,
          mode: item.mode,
          participantId: item.participantId || null,
          attachmentId: item.id,
        });
      }
    } catch (error) {
      failures.push({ item, error });
    }
  }));

  if (failures.length) {
    console.error(`Could not delete ${failures.length} AI image attachment(s).`);
  }
  return { deleted: unique.size - failures.length, failed: failures.length };
}

export async function cleanupAiRoom(roomCode, aiSessions) {
  if (!aiSessions) return { deleted: 0, failed: 0 };
  // Serialize cleanup with shared AI turns. Otherwise a request that started
  // just before room closure could recreate session data after cleanup finished.
  const removeSessions = () => aiSessions.deleteRoomSessionsWithAttachments(roomCode);
  const result = aiSessions.withRoomLock
    ? await aiSessions.withRoomLock(roomCode, removeSessions)
    : await removeSessions();
  return deleteAiAttachmentRecords(result.attachments || []);
}
