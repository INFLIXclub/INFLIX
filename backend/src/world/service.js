import { validPoster } from './posters.js';
import { randomUUID } from 'node:crypto';
import { getAuthDb } from '../auth/db.js';

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const day = 86400000;
export class WorldError extends Error {}
function requireValue(value, message = 'This item is no longer available.') {
  if (!value) throw new WorldError(message);
}
function hasContact(text) {
  return /@|https?:|www\.|(?:\+?\d[ .()-]*){8}/i.test(text.normalize('NFKC'));
}
function field(value, max, optional = false, personal = false) {
  const text = typeof value === 'string' ? value.trim() : '';
  requireValue(
    (optional || text) && [...text].length <= max && !text.includes('\0'),
    'Check the length of your entry.',
  );
  if (!personal) requireValue(!hasContact(text), 'Share contact details only in private chat.');
  return text;
}
function image(value) {
  if (!value) return null;
  requireValue(
    typeof value === 'string' &&
      value.length < 120000 &&
      /^data:image\/jpeg;base64,\/9j\/[a-z0-9+/]+=*$/i.test(value),
    'Choose a smaller photo.',
  );
  return value;
}
const active = 'closed=0 AND expires_at>?';
export async function worldAction(user, input, clock = Date.now) {
  const { action, id = '' } = input;
  requireValue(typeof id === 'string' && id.length <= 80);
  const db = getAuthDb();
  const tx = await db.transaction(action === 'view' ? 'read' : 'write');
  const now = clock();
  const run = (sql, ...args) => tx.execute({ sql, args });
  const rows = async (...args) => (await run(...args)).rows;
  const one = async (...args) => (await rows(...args))[0];
  const changed = async (...args) => requireValue((await run(...args)).rowsAffected);
  const result = { now };
  const member = async () => {
    const pair = await one(
      'SELECT a,b FROM world_connections WHERE id=? AND active=1 AND ? IN (a,b)',
      id,
      user,
    );
    requireValue(pair);
    if (action !== 'view') result.audience = { users: [pair.a, pair.b] };
  };
  try {
    switch (action) {
      case 'heartbeat': {
        const before = await one('SELECT visible,seen FROM world_profiles WHERE user=?', user);
        if (before?.visible && now - before.seen >= 90000) result.audience = {};
        await run(
          'INSERT INTO world_profiles(user,seen) VALUES(?,?) ON CONFLICT(user) DO UPDATE SET seen=excluded.seen',
          user,
          now,
        );
        break;
      }
      case 'profile': {
        result.audience = {};
        const details = { name: field(input.name, 40) };
        for (const key of ['bio', 'preferences', 'languages', 'genres', 'favourites'])
          details[key] = field(input[key], 160, true);
        details.country = field(input.country, 2, true).toUpperCase();
        requireValue(
          !details.country || (/^[A-Z]{2}$/.test(details.country) && regions.of(details.country)),
          'Choose a country.',
        );
        await run(
          `INSERT INTO world_profiles(user,details,photo,visible,seen) VALUES(?,?,?,?,?)
          ON CONFLICT(user) DO UPDATE SET details=excluded.details,photo=excluded.photo,visible=excluded.visible,seen=excluded.seen`,
          user,
          JSON.stringify(details),
          image(input.photo),
          Number(input.visible === true),
          now,
        );
        break;
      }
      case 'save': {
        result.audience = { sections: ['Discovery', 'My Posts'] };
        const title = field(input.title, 100);
        const values = [
          title,
          field(input.genre, 40),
          field(input.language, 40),
          field(input.invitation, 500),
          field(input.preferred, 60, true),
          validPoster(input.poster) ? input.poster : image(input.poster),
        ];
        const posts = await rows(
          'SELECT id,title FROM world_posts WHERE owner=? AND ' + active,
          user,
          now,
        );
        const normalize = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
        requireValue(
          !posts.some((p) => p.id !== id && normalize(p.title) === normalize(title)),
          'You already have an invitation for this title.',
        );
        if (id) {
          const old = posts.find((p) => p.id === id);
          requireValue(old && old.title === title, 'Close this invitation to change the title.');
          await changed(
            'UPDATE world_posts SET title=?,genre=?,language=?,invitation=?,preferred=?,poster=? WHERE id=? AND owner=?',
            ...values,
            id,
            user,
          );
        } else {
          requireValue(posts.length < 5, 'Close an invitation first. You can have five active posts.');
          await run(
            'INSERT INTO world_posts(id,owner,title,genre,language,invitation,preferred,poster,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
            randomUUID(),
            user,
            ...values,
            now,
            now + day,
          );
        }
        break;
      }
      case 'close':
        result.audience = { sections: ['Discovery', 'Requests', 'My Posts'] };
        await changed(
          'UPDATE world_posts SET closed=1 WHERE id=? AND owner=? AND ' + active,
          id,
          user,
          now,
        );
        await run("UPDATE world_requests SET status='Expired' WHERE post=? AND status='Pending'", id);
        break;
      case 'hide':
      case 'interest': {
        const post = await one(
          'SELECT owner FROM world_posts WHERE id=? AND owner<>? AND ' + active,
          id,
          user,
          now,
        );
        requireValue(post);
        result.audience = { users: action === 'hide' ? [user] : [user, post.owner] };
        if (action === 'hide') await run('INSERT OR IGNORE INTO world_hidden VALUES(?,?)', user, id);
        else {
          requireValue(
            !(await one(
              "SELECT id FROM world_requests WHERE post=? AND sender=? AND status='Pending'",
              id,
              user,
            )),
            'Request already sent.',
          );
          requireValue(
            !(await one(
              'SELECT id FROM world_connections WHERE active=1 AND a=? AND b=?',
              ...[user, post.owner].sort(),
            )),
            'You are already connected.',
          );
          await run("INSERT INTO world_requests VALUES(?,?,?,'Pending',?)", randomUUID(), id, user, now);
        }
        break;
      }
      case 'accept':
      case 'decline':
      case 'cancel': {
        const req = await one(
          `SELECT sender,owner,title FROM world_requests r JOIN world_posts p ON p.id=r.post
          WHERE r.id=? AND status='Pending' AND ` + active,
          id,
          now,
        );
        requireValue(req && (action === 'cancel' ? req.sender : req.owner) === user);
        result.audience = { users: [req.owner, req.sender] };
        if (action === 'accept') {
          await changed(
            'INSERT OR IGNORE INTO world_connections(id,a,b,title) VALUES(?,?,?,?)',
            id,
            ...[user, req.sender].sort(),
            req.title,
          );
        }
        await changed(
          'UPDATE world_requests SET status=? WHERE id=?',
          { accept: 'Accepted', decline: 'Declined', cancel: 'Cancelled' }[action],
          id,
        );
        break;
      }
      case 'remove':
        await member();
        await run('UPDATE world_connections SET active=0 WHERE id=?', id);
        await run('DELETE FROM world_messages WHERE connection=?', id);
        break;
      case 'read': {
        await member();
        requireValue(typeof input.through === 'string');
        const marked = await run(
          `INSERT OR IGNORE INTO world_reads(message)
           SELECT id FROM world_messages WHERE connection=? AND sender<>? AND expires_at>?
           AND rowid <= (SELECT rowid FROM world_messages WHERE connection=? AND id=?)`,
          id,
          user,
          now,
          id,
          input.through,
        );
        result.audience = marked.rowsAffected ? { users: [user], sections: ['Connections'] } : undefined;
        break;
      }
      case 'send': {
        await member();
        const room = input.room || null;
        requireValue(!room || (typeof room === 'string' && /^[A-Z0-9]{6}$/.test(room)));
        await run(
          'INSERT INTO world_messages VALUES(?,?,?,?,?,?,?)',
          randomUUID(),
          id,
          user,
          room ? 'Join my watch room' : field(input.body, 1500, false, true),
          room,
          now,
          now + day,
        );
        break;
      }
      case 'view': {
        const { section } = input;
        const ids = new Set([user]);
        const offset = Number.isSafeInteger(input.offset) && input.offset > 0 ? input.offset : 0;
        if (section === 'Discovery' || section === 'My Posts') {
          const mine = section === 'My Posts';
          const search = !mine && typeof input.search === 'string' ? input.search.trim().slice(0, 100) : '';

          result.posts = await rows(
            `SELECT p.*,
            (SELECT count(*) FROM world_requests WHERE post=p.id AND status='Pending' AND (sender=? OR p.owner=?)) AS pending,
            EXISTS(SELECT 1 FROM world_connections WHERE active=1 AND ? IN(a,b) AND p.owner IN(a,b)) AS connected
            FROM world_posts p WHERE ${active} AND owner${mine ? '=' : '<>'}? AND NOT EXISTS(SELECT 1 FROM world_hidden WHERE user=? AND post=p.id)
            ${search ? 'AND instr(lower(p.title), lower(?)) > 0' : ''}
            ORDER BY created_at DESC,id LIMIT 13 OFFSET ?`,
            user,
            user,
            user,
            now,
            user,
            user,
            ...(search ? [search] : []),
            offset,
          );
          result.more = result.posts.length > 12;
          result.posts = result.posts.slice(0, 12);
          result.posts.forEach((p) => ids.add(p.owner));
        } else if (section === 'Requests') {
          result.requests = await rows(
            `SELECT r.id,r.sender,p.owner,p.title,p.expires_at,
            CASE WHEN status='Pending' AND (closed=1 OR expires_at<=?) THEN 'Expired' ELSE status END status
            FROM world_requests r JOIN world_posts p ON p.id=r.post WHERE ${input.sent === true ? 'sender' : 'owner'}=?
            ORDER BY r.created_at DESC,r.id LIMIT 13 OFFSET ?`,
            now,
            user,
            offset,
          );
          result.more = result.requests.length > 12;
          result.requests = result.requests.slice(0, 12);
          result.requests.forEach((r) => ids.add(r.owner === user ? r.sender : r.owner));
        } else if (section === 'Connections') {
          result.connections = await rows(
            `SELECT c.id,c.title,CASE WHEN c.a=? THEN c.b ELSE c.a END partner,
              m.body AS preview,m.created_at AS activity,m.sender AS author,
              EXISTS(SELECT 1 FROM world_messages incoming
                WHERE incoming.connection=c.id AND incoming.sender<>? AND incoming.expires_at>?
                AND NOT EXISTS(SELECT 1 FROM world_reads WHERE message=incoming.id)) AS unread
             FROM world_connections c LEFT JOIN world_messages m ON m.id=(
               SELECT id FROM world_messages WHERE connection=c.id AND expires_at>?
               ORDER BY created_at DESC,rowid DESC LIMIT 1)
             WHERE c.active=1 AND ? IN(c.a,c.b) AND (length(?)=0 OR c.id=?)
             ORDER BY activity DESC,c.rowid DESC LIMIT 13 OFFSET ?`,
            user,
            user,
            now,
            now,
            user,
            id,
            id,
            id ? 0 : offset,
          );
          result.more = result.connections.length > 12;
          result.connections = result.connections.slice(0, 12);
          result.connections.forEach((c) => ids.add(c.partner));
          if (id && result.connections.some((c) => c.id === id)) {
            await member();
            result.messages = await rows(
              'SELECT * FROM world_messages WHERE connection=? AND expires_at>? ORDER BY created_at DESC,rowid DESC LIMIT 101 OFFSET ?',
              id,
              now,
              offset,
            );
            result.more = result.messages.length > 100;
            result.messages = result.messages.slice(0, 100).reverse();
          }
        } else requireValue(section === 'My Profile');
        result.people = {};
        for (const row of await rows(
          `SELECT u.id,u.display_name,u.avatar_url,p.* FROM auth_users u LEFT JOIN world_profiles p ON p.user=u.id
          WHERE u.deleted_at IS NULL AND u.id IN (${Array.from(ids, () => '?').join(',')})`,
          ...ids,
        )) {
          const details = JSON.parse(row.details || '{}');
          result.people[row.id] = {
            ...details,
            name: details.name || (hasContact(row.display_name) ? 'Viewer' : row.display_name),
            photo: row.photo,
            avatar: row.avatar_url,
            visible: !!row.visible,
            seen: row.visible ? row.seen : null,
          };
        }
        break;
      }
      default:
        throw new WorldError('Unknown action.');
    }
    await tx.commit();
    return result;
  } finally {
    tx.close();
  }
}

export async function cleanWorld(now = Date.now()) {
  await getAuthDb().batch(
    [
      { sql: 'DELETE FROM world_messages WHERE expires_at<=?', args: [now] },
      {
        sql: "UPDATE world_requests SET status='Expired' WHERE status='Pending' AND post IN (SELECT id FROM world_posts WHERE expires_at<=?)",
        args: [now],
      },
      {
        sql: "UPDATE world_posts SET poster=NULL,invitation='—',closed=1 WHERE (expires_at<=? OR closed=1) AND invitation<>'—'",
        args: [now],
      },
    ],
    'write',
  );
}
