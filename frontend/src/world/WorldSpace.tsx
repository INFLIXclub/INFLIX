import { useRoomBack } from '../useRoomBack';
import { useWorldUpdates } from './useWorldUpdates';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Languages,
  CalendarClock,
  Clapperboard,
  Pencil,
  UserCheck,
  Heart,
  Tags,
  Clock3,
  Film,
  Plus,
  ArrowUp,
  Search,
  ImagePlus,
  Smile,
  X,
} from 'lucide-react';
import './WorldSpace.css';

type Person = {
  name: string;
  country?: string;
  visible?: boolean;
  seen?: number;
  photo?: string;
  avatar?: string;
  bio?: string;
  languages?: string;
  preferences?: string;
  genres?: string;
  favourites?: string;
};
type Post = {
  id: string;
  owner: string;
  title: string;
  genre: string;
  language: string;
  invitation: string;
  preferred: string;
  poster?: string;
  expires_at: number;
  pending: number;
  connected: number;
};
type Request = {
  id: string;
  title: string;
  owner: string;
  sender: string;
  status: string;
  expires_at: number;
};
type Connection = {
  id: string;
  title: string;
  partner: string;
  preview?: string;
  activity?: number;
  author?: string;
  unread?: number;
};
type Message = {
  connection: string;
  id: string;
  sender: string;
  body: string;
  room?: string;
  created_at: number;
  expires_at: number;
};
export type Snapshot = {
  now: number;
  more?: boolean;
  people: Record<string, Person>;
  posts?: Post[];
  requests?: Request[];
  connections?: Connection[];
  messages?: Message[];
};
type Props = {
  cache: Map<string, Snapshot>;
  preview?: boolean;
  section: string;
  account: string;
  room: string;
  description: string;
};
type Fields = Record<string, unknown>;
const profileFields = {
  bio: 'About me',
  languages: 'Languages',
  preferences: 'Watching preferences',
  genres: 'Favourite genres',
  favourites: 'Favourite movies and shows',
} as const;
const keys = Object.keys(profileFields) as (keyof typeof profileFields)[];
const countries = new Intl.DisplayNames(['en'], { type: 'region' });
const countryNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const countryOptions = Array.from({ length: 676 }, (_, i) =>
  String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)),
)
  .filter((code) => countryNames.of(code) && !['EU', 'UN', 'ZZ'].includes(code))
  .sort((a, b) => countries.of(a)!.localeCompare(countries.of(b)!));
const flag = (code: string) => String.fromCodePoint(...[...code].map((c) => 127397 + c.charCodeAt(0)));
function remaining(ms: number) {
  return ms >= 3600000 ? Math.ceil(ms / 3600000) + 'h' : Math.ceil(ms / 60000) + 'm';
}
function elapsed(ms: number) {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  return minutes < 60
    ? minutes + 'm'
    : minutes < 1440
      ? Math.floor(minutes / 60) + 'h'
      : Math.floor(minutes / 1440) + 'd';
}
async function api(account: string, action: string, fields: Fields = {}) {
  const res = await fetch('/api/world', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, action, account }),
  });
  if (res.status === 404) throw new Error('World is unavailable on this server.');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Please try again.');
  return data as Snapshot;
}

type Match = { title: string; type: string; year?: number; poster: string };
function Avatar({ person }: { person: Person }) {
  const src = person.photo || person.avatar;
  const [failed, fail] = useState('');
  return src && src !== failed ? (
    <img src={src} alt="" referrerPolicy="no-referrer" onError={() => fail(src)} />
  ) : (
    <b>{Array.from(person.name)[0]?.toUpperCase()}</b>
  );
}

function Photo({
  viewer,
  initial,
  poster = false,
  account = '',
  title = '',
  onChoose,
  loading,
}: {
  viewer?: Person;
  onChoose?: (s: string) => void;
  loading?: (v: boolean) => void;
  initial?: string;
  poster?: boolean;
  account?: string;
  title?: string;
}) {
  const chosen = useRef('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [manual, override] = useState(!!initial);
  const [status, report] = useState('');
  useEffect(() => {
    if (!poster || manual) return;
    if (chosen.current && title === chosen.current) return;
    chosen.current = '';
    const query = title.trim();
    set('');
    setMatches([]);
    report('');
    if (!query) return;
    loading?.(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      report('Looking for posters…');
      try {
        const res = await fetch('/api/world', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account, action: 'posters', title: query }),
        });
        if (!res.ok) throw Error();
        const { items }: { items: Match[] } = await res.json();
        if (controller.signal.aborted) return;
        setMatches(items);
        const exact = items.find((item) => item.title.toLowerCase() === query.toLowerCase());
        if (exact) set(exact.poster);
        report(items.length ? '' : 'No match. You can upload a poster.');
      } catch {
        if (!controller.signal.aborted) report('Search unavailable. You can upload a poster.');
      } finally {
        if (!controller.signal.aborted) loading?.(false);
      }
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
      loading?.(false);
    };
  }, [account, title, poster, manual, loading]);
  const [src, set] = useState(initial || '');
  const [error, fail] = useState(false);
  async function resize(file: File) {
    try {
      if (file.size > 10000000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw Error();
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = poster ? 240 : 112;
      canvas.height = poster ? 360 : 112;
      const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
      const w = bitmap.width * scale,
        h = bitmap.height * scale;
      canvas.getContext('2d')!.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      bitmap.close();
      override(true);
      setMatches([]);
      report('');
      set(canvas.toDataURL('image/jpeg', 0.8));
      fail(false);
    } catch {
      fail(true);
    }
  }
  return (
    <div className="ws-photo">
      {!poster && viewer && <Avatar person={{ ...viewer, photo: src }} />}
      {poster && !src && !matches.length && (
        <span className="ws-blank" role="img" aria-label="Empty poster">
          <ImagePlus />
        </span>
      )}
      {poster && src && !matches.length && <img className="ws-blank" src={src} alt="Preview" />}
      {status && <small role="status">{status}</small>}
      {!!matches.length && (
        <div className="ws-matches" aria-label="Poster matches">
          {matches.map((item) => (
            <button
              key={item.poster}
              type="button"
              aria-pressed={src === item.poster}
              onClick={() => {
                set(item.poster);
                chosen.current = item.title;
                onChoose?.(item.title);
              }}
            >
              <img referrerPolicy="no-referrer" src={item.poster} alt={item.title} />
              <span>
                {item.title}
                <small>
                  {item.type} · {item.year}
                </small>
              </span>
            </button>
          ))}
        </div>
      )}
      <input type="hidden" name={poster ? 'poster' : 'photo'} value={src} />
      <label>
        {poster ? 'Choose poster' : 'Choose photo'}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void resize(f);
          }}
        />
      </label>
      {src && (
        <button
          type="button"
          onClick={() => {
            set('');
            override(true);
            setMatches([]);
            report('');
          }}
        >
          Remove
        </button>
      )}
      {error && <small>Choose a JPG, PNG or WebP under 10 MB.</small>}
    </div>
  );
}

export async function preloadWorld(account: string, section: string, cache: Map<string, Snapshot>) {
  if (cache.has(section)) return;
  try {
    const snapshot = await api(account, 'view', { section, offset: 0, sent: false });
    if (!cache.has(section)) cache.set(section, snapshot);
  } catch {
    /* The active page handles retries and errors. */
  }
}
export default function WorldSpace({ account, section, room, description, cache, preview }: Props) {
  const [data, setData] = useState<Snapshot | undefined>(() => cache.get(section));
  const [error, setError] = useState('');
  const [offline, setOffline] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useWorldUpdates(preview ? '' : account, section, refresh);
  const [finding, setFinding] = useState(false);
  const [title, setTitle] = useState('');
  const [offset, page] = useState(0);
  const [editing, edit] = useState<Post | 'new' | 'profile'>();
  const [profile, visit] = useState('');
  const [chat, open] = useState('');
  const [sent, outgoing] = useState(false);
  const [now, tick] = useState(Date.now);
  const [confirmation, ask] = useState<{ label: string; prompt: string; run: () => void }>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[chat] || '';
  const write = (value: string) => setDrafts((prev) => ({ ...prev, [chat]: value }));
  const [listPage, setListPage] = useState(0);
  const [inbox, setInbox] = useState<Snapshot | undefined>(() => cache.get(section));
  const [emoji, showEmoji] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      page(0);
      setSearch(query.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  function settleBack(box: HTMLDivElement, back: boolean) {
    swipe.current = null;
    const distance = parseFloat(box.style.getPropertyValue('--back')) || 0;
    const done = () => {
      box.style.removeProperty('--back');
      delete box.dataset.dragging;
      delete box.dataset.settling;
      if (back) {
        if (profile) visit('');
        else selectChat('');
      }
    };
    if (!distance || matchMedia('(prefers-reduced-motion: reduce)').matches) return done();
    box.dataset.settling = 'true';
    const target = back ? box.clientWidth : 0;
    const animations = Array.from(box.children).map((child) => {
      const from = child.classList.contains('ws-list') ? -box.clientWidth : 0;
      return child.animate(
        [distance, target].map((x) => ({ transform: 'translateX(' + (from + x) + 'px)' })),
        { duration: 170, easing: 'ease-out' },
      );
    });
    animations[0].onfinish = done;
  }
  function selectChat(id: string) {
    if (busy) return;
    visit('');

    if (chat === id) return;
    page(0);
    showEmoji(false);
    open(id);
  }
  useRoomBack('worldDetail', !preview && !!(confirmation || emoji || editing || profile || chat), () => {
    if (confirmation) ask(undefined);
    else if (emoji) showEmoji(false);
    else if (editing) edit(undefined);
    else if (profile) visit('');
    else selectChat('');
  });
  const end = useRef<HTMLDivElement>(null);
  const latest = data?.messages?.at(-1);
  const last = latest?.connection === chat ? latest.id : undefined;
  useEffect(() => {
    const log = end.current?.parentElement;
    if (log) log.scrollTop = log.scrollHeight;
  }, [last, chat, profile]);
  useEffect(() => {
    if (preview) return;
    const ping = () => {
      if (!document.hidden) void api(account, 'heartbeat').catch(() => {});
    };
    ping();
    const timer = setInterval(ping, 45000);
    return () => clearInterval(timer);
  }, [account, preview]);
  useEffect(() => {
    if (preview) return;
    let active = true,
      timer: number,
      delta = 0;
    async function load() {
      try {
        const [next, list] = await Promise.all([
          api(account, 'view', {
            section,
            id: chat,
            search,
            offset: section === 'Connections' && !chat ? listPage : offset,
            sent,
          }),
          chat ? api(account, 'view', { section, offset: listPage }) : undefined,
        ]);
        if (!active) return;
        delta = next.now - Date.now();
        tick(next.now);
        setOffline('');
        if (!chat && !offset && !listPage && !sent && !search) cache.set(section, next);
        if (list && !listPage) cache.set(section, list);
        setInbox(list ?? next);
        setData(list ? { ...next, people: { ...list.people, ...next.people } } : next);
        if (profile && !next.people[profile] && !list?.people[profile]) visit('');
        if (chat && !next.connections?.some((c) => c.id === chat)) {
          open('');
          page(0);
          write('');
        }
      } catch (e) {
        if (active) {
          setData(undefined);
          setOffline(e instanceof Error ? e.message : 'Unable to refresh World.');
        }
      } finally {
        if (active) timer = window.setTimeout(load, chat ? 15000 : 45000);
      }
    }
    void load();
    const clock = setInterval(() => tick(Date.now() + delta), 1000);
    return () => {
      active = false;
      clearInterval(clock);
      clearTimeout(timer);
    };
  }, [account, section, chat, offset, listPage, sent, revision, profile, search, cache, preview]);

  async function act(action: string, id = '', fields: Fields = {}) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api(account, action, { ...fields, id });
      if (action === 'send' && !fields.room) {
        page(0);
        write('');
      }
      if (action === 'remove') {
        visit('');
        open('');
        page(0);
        write('');
      }
      edit(undefined);
      refresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    if (finding) return;
    if (editing === 'profile') void act('profile', '', { ...fields, visible: fields.visible === 'on' });
    else void act('save', typeof editing === 'object' ? editing.id : '', fields);
  }
  function person(id: string) {
    const p = data?.people[id] || { name: 'Viewer' };
    const online = p.seen && now - p.seen < 90000;
    return (
      <button
        type="button"
        className="ws-person"
        disabled={!!profile || section === 'My Profile'}
        onClick={() => {
          visit(id);
        }}
      >
        <Avatar person={p} />
        <span>
          <strong>{p.name}</strong>
          <small>
            {p.seen && (
              <>
                {online && <i className="online" />}
                {online ? 'Online' : 'Seen ' + elapsed(now - p.seen) + ' ago'}{' '}
              </>
            )}
            {p.country && (
              <>
                {p.seen ? ' · ' : ''}
                {countries.of(p.country)} {flag(p.country)}
              </>
            )}
          </small>
        </span>
      </button>
    );
  }
  const mine = section === 'My Posts';
  const posts = data?.posts?.filter((p) => p.expires_at > now);
  const requests = data?.requests?.filter((r) => (r.sender === account) === sent);
  const current = data?.connections?.find((c) => c.id === chat);
  useEffect(() => {
    if (!chat || !last || !current?.unread || profile || offset) return;
    const mark = () => {
      if (!document.hidden)
        void api(account, 'read', { id: chat, through: last }).catch(() => {
          /* Retry with the next snapshot. */
        });
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [account, chat, last, current, profile, offset]);
  const self = data?.people[account];
  const who = profile ? data?.people[profile] : self;
  const post = typeof editing === 'object' ? editing : undefined;
  const empty = (
    <div className="ws-empty">
      <strong>
        {mine
          ? 'No active invitations'
          : section === 'Discovery'
            ? search
              ? 'No matching titles'
              : 'No invitations here yet'
            : section === 'Requests'
              ? 'No ' + (sent ? 'outgoing' : 'incoming') + ' requests'
              : 'No connections yet'}
      </strong>
      <p>{search ? 'Try another movie or series.' : description}</p>
    </div>
  );
  function invite(c: Connection) {
    ask({
      label: 'Share invite',
      prompt: 'Share the invite link for room ' + room + ' in this private chat?',
      run: () => act('send', c.id, { room }),
    });
  }
  const partner = [...(data?.connections ?? []), ...(inbox?.connections ?? [])].find(
    (c) => c.partner === profile,
  );
  const detailIcons = {
    languages: Languages,
    preferences: CalendarClock,
    genres: Tags,
    favourites: Heart,
    bio: Film,
  };
  const profileView = who ? (
    <div className="ws-profile">
      <div className="ws-identity">
        {person(profile || account)}
        {!profile ? (
          <button onClick={() => edit('profile')}>
            <Pencil />
            Edit profile
          </button>
        ) : (
          <button aria-label="Close profile" onClick={() => visit('')}>
            <X />
          </button>
        )}
      </div>
      {who.bio && <p>{who.bio}</p>}
      <dl>
        {keys.map((k) => {
          if (k === 'bio' || !who[k]) return null;
          const Icon = detailIcons[k];
          return (
            <div key={k}>
              <dt>
                <Icon />
                {profileFields[k]}
              </dt>
              <dd>
                {who[k]
                  .split(/[,;\n]/)
                  .map((v) => v.trim())
                  .filter(Boolean)
                  .map((v, i) => (
                    <span key={i}>{v}</span>
                  ))}
              </dd>
            </div>
          );
        })}
      </dl>
      {partner && (
        <div className="ws-actions">
          <button onClick={() => invite(partner)}>Start watching together</button>
          <button
            className="ws-remove"
            onClick={() =>
              ask({
                label: 'Remove connection',
                prompt: 'Delete this chat for both of you? You can reconnect through a new request.',
                run: () => act('remove', partner.id),
              })
            }
          >
            Remove
          </button>
        </div>
      )}
    </div>
  ) : null;
  const examples = {
    bio: 'I love late-night movies',
    languages: 'English, Hindi',
    preferences: 'Weekends after 8 pm',
    genres: 'Comedy, sci-fi',
    favourites: 'Interstellar, Dark',
  };
  return (
    <>
      {editing && (
        <h2 className="ws-edit-heading">
          {editing === 'new' ? 'Create post' : editing === 'profile' ? 'Edit profile' : 'Edit post'}
        </h2>
      )}
      {confirmation && (
        <dialog
          className="ws-confirm"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          aria-label={confirmation.label}
          onCancel={() => ask(undefined)}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <p>{confirmation.prompt}</p>
          <div className="ws-actions">
            <button onClick={() => ask(undefined)}>Cancel</button>
            <button
              onClick={() => {
                confirmation.run();
                ask(undefined);
              }}
            >
              {confirmation.label}
            </button>
          </div>
        </dialog>
      )}
      {section === 'Discovery' && !profile && (
        <div className="ws-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            placeholder="Search movies and series"
            aria-label="Search movies and series"
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <div className="ws" role="region" aria-label={section} aria-busy={busy}>
        {(error || offline) && (
          <button
            role="alert"
            onClick={() => {
              setError('');
              refresh((n) => n + 1);
            }}
          >
            {error || offline} · Refresh
          </button>
        )}
        {!data && !error && !offline && <p role="status">Loading…</p>}
        {editing ? (
          <form className={editing === 'profile' ? 'ws-form ws-editor' : 'ws-form'} onSubmit={submit}>
            {editing === 'profile' ? (
              <>
                <Photo viewer={self} initial={self?.photo} />
                <label>
                  World display name
                  <input
                    name="name"
                    placeholder="Alex"
                    required
                    maxLength={40}
                    defaultValue={self?.name}
                  />
                </label>
                <label>
                  Country
                  <select name="country" defaultValue={self?.country || ''}>
                    <option value="">Prefer not to say</option>
                    {countryOptions.map((code) => (
                      <option value={code} key={code}>
                        {flag(code)} {countries.of(code)}
                      </option>
                    ))}
                  </select>
                </label>
                {keys.map((k) => (
                  <label key={k} data-field={k}>
                    {profileFields[k]}
                    <input placeholder={examples[k]} name={k} maxLength={160} defaultValue={self?.[k]} />
                  </label>
                ))}
                <label className="ws-privacy">
                  Show online and last seen
                  <input type="checkbox" role="switch" name="visible" defaultChecked={self?.visible} />
                </label>
              </>
            ) : (
              <>
                <label>
                  Movie or series
                  <input
                    name="title"
                    placeholder="Interstellar"
                    onChange={(e) => setTitle(e.target.value)}
                    required
                    readOnly={!!post}
                    value={post?.title ?? title}
                    maxLength={100}
                  />
                </label>
                <Photo
                  loading={setFinding}
                  onChoose={post ? undefined : setTitle}
                  account={account}
                  initial={post?.poster}
                  title={post?.title || title}
                  poster
                />
                <div className="ws-pair">
                  <label>
                    Genre
                    <input
                      name="genre"
                      placeholder="Sci-fi"
                      required
                      maxLength={40}
                      defaultValue={post?.genre}
                    />
                  </label>
                  <label>
                    Language
                    <input
                      name="language"
                      placeholder="English"
                      required
                      maxLength={40}
                      defaultValue={post?.language}
                    />
                  </label>
                </div>
                <label>
                  Preferred time · optional
                  <input
                    name="preferred"
                    maxLength={60}
                    defaultValue={post?.preferred}
                    placeholder="Tonight at 8 pm IST"
                  />
                </label>
                <label>
                  Invitation · 500 characters
                  <textarea
                    required
                    name="invitation"
                    placeholder="Anyone up for a movie tonight? First-time viewers welcome."
                    maxLength={500}
                    rows={4}
                    defaultValue={post?.invitation}
                  />
                </label>
                <small>Invitations expire 24 hours after posting.</small>
              </>
            )}
            <div className="ws-actions">
              <button type="button" onClick={() => edit(undefined)}>
                Cancel
              </button>
              <button className="primary" disabled={busy || finding}>
                {editing === 'new' ? 'Publish' : 'Save changes'}
              </button>
            </div>
          </form>
        ) : (profile && section !== 'Connections') || section === 'My Profile' ? (
          profileView
        ) : (
          <>
            {mine && (
              <button
                className="ws-create"
                onClick={() => {
                  setTitle('');
                  edit('new');
                }}
              >
                <Plus />
                Create post
              </button>
            )}
            {posts?.length === 0 && empty}
            {posts?.map((p) => (
              <article key={p.id} className={mine ? 'ws-card' : 'ws-card ws-discovery'}>
                {p.poster ? (
                  <img referrerPolicy="no-referrer" className="ws-poster" src={p.poster} alt={p.title} />
                ) : (
                  <div className="ws-poster" aria-hidden="true">
                    <Film />
                  </div>
                )}
                <div className="ws-top">
                  {person(p.owner)}
                  <small>
                    <Clock3 />
                    {remaining(p.expires_at - now)} left
                  </small>
                  {!mine && (
                    <button aria-label="Hide post" onClick={() => act('hide', p.id)}>
                      <X />
                    </button>
                  )}
                </div>
                <div className="ws-copy">
                  <p>{p.invitation}</p>
                  <div className="ws-tags">
                    {mine ? (
                      <strong>{p.title}</strong>
                    ) : (
                      <div className="ws-title">
                        <strong>
                          <Clapperboard />
                          <span>{p.title}</span>
                        </strong>
                      </div>
                    )}
                    <span className="ws-genre">{p.genre}</span>
                    <span>
                      <Languages />
                      {p.language}
                    </span>
                    {p.preferred && (
                      <span className="ws-time">
                        <CalendarClock />
                        {p.preferred}
                      </span>
                    )}
                  </div>
                </div>
                <div className="ws-actions">
                  {!mine && p.preferred && (
                    <span className="ws-schedule">
                      <CalendarClock />
                      {p.preferred}
                    </span>
                  )}
                  {mine ? (
                    <>
                      {!!p.pending && (
                        <small>
                          {p.pending} pending {p.pending === 1 ? 'request' : 'requests'}
                        </small>
                      )}
                      <button onClick={() => edit(p)}>Edit</button>
                      <button
                        onClick={() =>
                          ask({
                            label: 'Delete post',
                            prompt: 'Delete this post? Pending requests will expire.',
                            run: () => act('close', p.id),
                          })
                        }
                      >
                        Delete
                      </button>
                    </>
                  ) : (
                    <button
                      className="primary"
                      disabled={busy || !!p.pending || !!p.connected}
                      onClick={() => act('interest', p.id)}
                    >
                      {p.connected ? (
                        <>
                          <UserCheck />
                          Connected
                        </>
                      ) : p.pending ? (
                        'Requested'
                      ) : (
                        "I'm Interested"
                      )}
                    </button>
                  )}
                </div>
              </article>
            ))}

            {requests && (
              <div className="ws-actions">
                <button
                  aria-pressed={!sent}
                  onClick={() => {
                    page(0);
                    outgoing(false);
                  }}
                >
                  Incoming
                </button>
                <button
                  aria-pressed={sent}
                  onClick={() => {
                    page(0);
                    outgoing(true);
                  }}
                >
                  Outgoing
                </button>
              </div>
            )}
            {!requests?.length && requests && empty}
            {requests?.map((r) => {
              const status = r.status === 'Pending' && r.expires_at <= now ? 'Expired' : r.status;
              return (
                <article className="ws-row ws-request" key={r.id}>
                  {person(sent ? r.owner : r.sender)}
                  <strong className="ws-film">
                    <Clapperboard />
                    {r.title}
                  </strong>
                  <div className="ws-actions">
                    {status !== 'Pending' ? (
                      <span className="ws-state" data-approved={status === 'Accepted'}>
                        {status === 'Accepted' ? 'Approved' : status}
                      </span>
                    ) : sent ? (
                      <>
                        <small>Pending</small>
                        <button onClick={() => act('cancel', r.id)}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button className="primary" onClick={() => act('accept', r.id)}>
                          Accept
                        </button>
                        <button onClick={() => act('decline', r.id)}>Decline</button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
            {section === 'Connections' && data && (
              <>
                {!inbox?.connections?.length && !listPage && !chat && empty}
                {!!(inbox?.connections?.length || listPage || chat) && (
                  <div
                    className="ws-inbox"
                    data-open={!!(chat || profile)}
                    onTouchStart={(e) => {
                      swipe.current = null;
                      if ((!chat && !profile) || busy || e.currentTarget.dataset.settling) return;
                      e.stopPropagation();
                      if (
                        e.touches.length !== 1 ||
                        (e.target as Element).closest('form') ||
                        (e.currentTarget.closest('.world-panel')?.clientWidth ?? 0) > 740
                      )
                        return;
                      swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                    }}
                    onTouchMove={(e) => {
                      const start = swipe.current;
                      if (!start) return;
                      const dx = e.touches[0].clientX - start.x,
                        dy = e.touches[0].clientY - start.y;
                      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
                        settleBack(e.currentTarget, false);
                        return;
                      }
                      if (!profile || !chat) e.currentTarget.dataset.dragging = 'true';
                      e.currentTarget.style.setProperty('--back', Math.max(0, dx) + 'px');
                    }}
                    onTouchCancel={(e) => {
                      if (swipe.current) settleBack(e.currentTarget, false);
                    }}
                    onTouchEnd={(e) => {
                      const start = swipe.current;
                      if (!start) return;
                      const point = e.changedTouches[0];
                      settleBack(
                        e.currentTarget,
                        !!point &&
                          point.clientX - start.x >=
                            Math.max(55, Math.abs(point.clientY - start.y) * 1.6),
                      );
                    }}
                  >
                    <div className="ws-list">
                      {inbox?.connections?.map((c) => {
                        const partner = inbox.people[c.partner] || { name: 'Viewer' };
                        const unread = !!c.unread && !(chat === c.id && !offset && last && current);
                        const date = c.activity ? new Date(c.activity) : null;
                        const time =
                          date &&
                          (date.toDateString() === new Date(now).toDateString()
                            ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                            : date.toLocaleDateString([], { month: 'short', day: 'numeric' }));
                        return (
                          <article
                            className="ws-conversation"
                            data-selected={chat === c.id}
                            data-unread={unread}
                            key={c.id}
                          >
                            <button
                              className="ws-avatar"
                              aria-label={'View profile of ' + partner.name}
                              onClick={() => visit(c.partner)}
                            >
                              <Avatar person={partner} />
                            </button>
                            <button
                              className="ws-chat-link"
                              aria-label={'Open chat with ' + partner.name + (unread ? ', unread' : '')}
                              onClick={() => selectChat(c.id)}
                            >
                              <strong>{partner.name}</strong>
                              {date && <time dateTime={date.toISOString()}>{time}</time>}
                              <span>
                                {c.preview
                                  ? (c.author === account ? 'You · ' : '') + c.preview
                                  : partner.seen
                                    ? now - partner.seen < 90000
                                      ? 'Online'
                                      : 'Seen ' + elapsed(now - partner.seen) + ' ago'
                                    : 'Start a conversation'}
                              </span>
                              {unread && <i aria-hidden="true" />}
                            </button>
                          </article>
                        );
                      })}
                      <div className="ws-actions">
                        {listPage > 0 && (
                          <button onClick={() => setListPage(listPage - 12)}>Previous</button>
                        )}
                        {inbox?.more && <button onClick={() => setListPage(listPage + 12)}>Next</button>}
                      </div>
                    </div>
                    {profile ? (
                      <div className="ws-partner">{profileView}</div>
                    ) : (
                      chat && (
                        <div className="ws-thread" key={chat}>
                          <div className="ws-actions">
                            {current && person(current.partner)}
                            {current && (
                              <strong className="ws-film">
                                <Clapperboard />
                                <span>{current.title}</span>
                              </strong>
                            )}
                          </div>
                          <div className="ws-log" role="log">
                            {data?.messages
                              ?.filter((m) => m.connection === chat && m.expires_at > now)
                              .map((m) => (
                                <div key={m.id} className={m.sender === account ? 'own' : ''}>
                                  {m.room ? (
                                    <a
                                      href={'/room/' + m.room}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      {m.body} · {m.room}
                                    </a>
                                  ) : (
                                    m.body
                                  )}
                                  <small>
                                    {new Date(m.created_at).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </small>
                                </div>
                              ))}
                            <div ref={end} />
                          </div>

                          <small>Messages disappear after 24 hours.</small>
                          <form
                            className="ws-compose"
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!draft.trim()) return;
                              showEmoji(false);
                              void act('send', chat, { body: draft });
                            }}
                            onKeyDown={(e) => {
                              if (emoji && e.key === 'Escape') {
                                e.stopPropagation();
                                showEmoji(false);
                                input.current?.focus();
                              }
                            }}
                            onBlur={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget)) showEmoji(false);
                            }}
                          >
                            {emoji && (
                              <div className="ws-emoji" role="group" aria-label="Emoji">
                                {[
                                  '😀',
                                  '😂',
                                  '🥹',
                                  '😍',
                                  '😎',
                                  '🤔',
                                  '😭',
                                  '😅',
                                  '🙌',
                                  '👍',
                                  '👏',
                                  '❤️',
                                  '🔥',
                                  '✨',
                                  '🍿',
                                  '🎬',
                                  '👀',
                                  '🚀',
                                ].map((icon) => (
                                  <button
                                    key={icon}
                                    type="button"
                                    onClick={() => {
                                      const el = input.current;
                                      if (!el) return;
                                      const at = el.selectionStart ?? draft.length;
                                      const value =
                                        draft.slice(0, at) + icon + draft.slice(el.selectionEnd ?? at);
                                      if (value.length > 1500) return;
                                      write(value);
                                      showEmoji(false);
                                      el.focus();
                                      requestAnimationFrame(() =>
                                        el.setSelectionRange(at + icon.length, at + icon.length),
                                      );
                                    }}
                                  >
                                    {icon}
                                  </button>
                                ))}
                              </div>
                            )}
                            <button
                              type="button"
                              aria-label="Choose emoji"
                              aria-expanded={emoji}
                              onClick={() => showEmoji(!emoji)}
                            >
                              <Smile />
                            </button>
                            <input
                              ref={input}
                              readOnly={busy}
                              aria-label="Private message"
                              placeholder="Write a message"
                              maxLength={1500}
                              value={draft}
                              onChange={(e) => write(e.target.value)}
                              onFocus={() => showEmoji(false)}
                            />
                            <button
                              disabled={!current || busy || !draft.trim()}
                              aria-label="Send message"
                            >
                              <ArrowUp />
                            </button>
                          </form>
                        </div>
                      )
                    )}
                  </div>
                )}
              </>
            )}
            {(section !== 'Connections' || chat) && (offset > 0 || data?.more) && (
              <div className="ws-actions">
                {offset > 0 && (
                  <button onClick={() => page(Math.max(0, offset - (chat ? 100 : 12)))}>
                    {chat ? 'Newer' : 'Previous'}
                  </button>
                )}
                {data?.more && (
                  <button onClick={() => page(offset + (chat ? 100 : 12))}>
                    {chat ? 'Older' : 'Next'}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
