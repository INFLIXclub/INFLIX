import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';

// Only invalidations cross the wire. Every snapshot still checks the session and membership.
const clients = new Set();
const processId = randomUUID();
const channel = 'inflix:world:changes:v1';
let publisher, subscriber;
function deliver({ users, sections }) {
  for (const client of clients) {
    if (users && !users.includes(client.user)) continue;
    if (sections && !sections.includes(client.section)) continue;
    client.res.write('change\n');
  }
}
function relay() {
  if (
    publisher ||
    !(process.env.VERCEL || process.env.NODE_ENV === 'production') ||
    !process.env.REDIS_URL ||
    process.env.PLAYWRIGHT_TEST
  )
    return;
  publisher = new Redis(process.env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  subscriber = new Redis(process.env.REDIS_URL);
  for (const connection of [publisher, subscriber]) connection.on('error', () => {});
  subscriber.on('message', (_, raw) => {
    try {
      const event = JSON.parse(raw);
      if (event.origin !== processId) deliver(event);
    } catch {
      /* ignore invalid events */
    }
  });
  subscriber.subscribe(channel).catch(() => {});
}
export function notifyWorld(users, sections) {
  const event = { users, sections, origin: processId };
  deliver(event);
  relay();
  if (publisher) {
    const publish = () => publisher.publish(channel, JSON.stringify(event)).catch(() => {});
    if (publisher.status === 'ready') return publish();
    publisher.once('ready', publish);
  }
}
export function streamWorld(res, user, section) {
  relay();
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Accel-Buffering', 'no');
  const client = { res, user, section };
  clients.add(client);
  res.write('ready\n');
  const keep = setInterval(() => res.write('ping\n'), 15000);
  const lifetime = setTimeout(() => res.end(), process.env.VERCEL ? 50000 : 240000);
  res.once('close', () => {
    clients.delete(client);
    clearInterval(keep);
    clearTimeout(lifetime);
  });
}
