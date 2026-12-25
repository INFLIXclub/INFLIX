import { handleRoomBack, useRoomBack } from './useRoomBack';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Info, Copy, Link2, LoaderCircle, Users } from 'lucide-react';
import { Modal } from './components';
import { callState, getIdentity, rememberIdentity, request, socket } from './lib';
import {
  clearLocalFiles,
  isLocalAdditionPending,
  releaseLocal,
} from './localFiles';
import type { Identity, Room } from './types';
import Landing from './Landing';
import MobileLanding from './MobileLanding';
import MobileHome from './MobileHome';
import AuthScreen from './AuthScreen';
import FeedbackWidget from './FeedbackWidget';

const WatchRoom = lazy(() => import('./WatchRoom'));
const pathCode = () =>
  /^\/room\/([A-Z2-9]{6})\/?$/i.exec(location.pathname)?.[1].toUpperCase() || '';

type EntryMode = 'create' | 'join';

// Create and Join are pages now, reached through the same hand-rolled History
// API the room deep links use. The URL decides everything outside a room: a
// room code path is an invitation (the join page, code prefilled), /create
// and /join are the entry pages, anything else is the landing.
const pathScreen = (): EntryMode | null => {
  const match = /^\/(create|join)\/?$/i.exec(location.pathname);
  return match ? (match[1].toLowerCase() as EntryMode) : null;
};

const readRoute = (): { screen: EntryMode | null; code: string } => {
  const code = pathCode();
  if (code) return { screen: 'join', code };
  return { screen: pathScreen(), code: '' };
};

// The join field takes a bare code or a pasted invitation link: a room path
// in the value hands over its code, anything else keeps only the characters
// a code can have.
const sanitizeCode = (raw: string) => {
  const linked = /\/room\/([A-Z2-9]{6})/i.exec(raw)?.[1];
  if (linked) return linked.toUpperCase();
  return raw
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 6);
};

function EntryScreen({
  mode,
  name,
  roomName,
  code,
  busy,
  error,
  connected,
  onName,
  onRoomName,
  onCode,
  onSubmit,
  onSwitch,
  onBack,
}: {
  mode: EntryMode;
  name: string;
  roomName: string;
  code: string;
  busy: boolean;
  error: string;
  connected: boolean;
  onName: (value: string) => void;
  onRoomName: (value: string) => void;
  onCode: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onSwitch: () => void;
  onBack: () => void;
}) {
  const nameInput = useRef<HTMLInputElement>(null);

  // A page, not an overlay: Esc walks you back, and the name field greets
  // you focused — on arrival, and again when you flip between the two pages.
  useEffect(() => {
    nameInput.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack, mode]);

  // One composition, twice. A narrow column floats on the dark — a quiet
  // mode switch, a single line of type, two pill fields, one action — and
  // Create and Join share every measurement of it. Only the words and the
  // second pill ever change, so flipping modes re-dresses one interface
  // instead of building another. `key={mode}` replays the entrance so the
  // change registers softly.
  const create = mode === 'create';
  return (
    <main className="entry">
      <div className="entry-light" aria-hidden="true" />
      <div className="entry-center">
        <header className="entry-head">
          <div className="entry-mark">INFLIX</div>
          <p className="entry-switch">
            {create ? (
              <>
                <span aria-current="page">Create</span>
                <i aria-hidden="true" />
                <button type="button" onClick={onSwitch}>
                  Join
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={onSwitch}>
                  Create
                </button>
                <i aria-hidden="true" />
                <span aria-current="page">Join</span>
              </>
            )}
          </p>
        </header>
        <div className="entry-stage" key={mode}>
          <h1 className="entry-title">
            {create ? (
              <>
                Good times start here<span className="entry-dot">.</span>
              </>
            ) : (
              <>
                Your people are waiting<span className="entry-dot">.</span>
              </>
            )}
          </h1>
          <p className="entry-sub">
            {create ? 'A private space for your favorite people.' : 'Someone saved you a seat.'}
          </p>
          <form onSubmit={onSubmit}>
            <label className="pill">
              <input
                ref={nameInput}
                value={name}
                onChange={(e) => onName(e.target.value)}
                placeholder="Your name"
                aria-label="Your name"
                maxLength={40}
                required
                autoComplete="given-name"
              />
            </label>
            {create ? (
              <label className="pill">
                <input
                  value={roomName}
                  onChange={(e) => onRoomName(e.target.value)}
                  placeholder=" "
                  aria-label="Room name"
                  maxLength={48}
                />
                <span className="entry-hints" aria-hidden="true">
                  <span>The Afterhours</span>
                  <span>Enter your own room name</span>
                </span>
              </label>
            ) : (
              <label className="pill">
                <input
                  className="code-input"
                  value={code}
                  onChange={(e) => onCode(sanitizeCode(e.target.value))}
                  placeholder=" "
                  aria-label="Room code"
                  minLength={6}
                  maxLength={200}
                  required
                  autoComplete="off"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <span className="entry-hints" aria-hidden="true">
                  <span>Room code</span>
                  <span>Enter room code</span>
                </span>
              </label>
            )}
            <p className="entry-hint">
              {create
                ? 'Only people you invite will find it.'
                : 'Paste a room code or an invitation link.'}
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button
              className="button primary entry-cta"
              type="submit"
              disabled={busy || !connected}
            >
              {busy ? (
                <LoaderCircle className="spin" size={16} />
              ) : (
                <>
                  {connected ? (create ? 'Create my room' : 'Let me in') : 'Connecting…'}
                  <ArrowRight size={16} />
                </>
              )}
            </button>
          </form>
          <button className="entry-home-link" type="button" onClick={onBack}>
            <ArrowLeft size={13} />
            Back to INFLIX
          </button>
        </div>
      </div>
      <footer className="entry-foot"></footer>
    </main>
  );
}

type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
};

export default function App() {
  const [identity, setIdentity] = useState<Identity>(getIdentity);
  const [room, setRoom] = useState<Room | null>(null);

  const previousRoomCode = useRef<string | null>(null);
  const previousLocalUrls = useRef<Set<string>>(new Set());

  // Reconcile local resources after committed room and playlist changes.
  // Temporary socket disconnections preserve the room state.
  useEffect(() => {
    const currentCode = room?.code ?? null;
    const previousCode = previousRoomCode.current;

    const currentUrls = new Set(
      (room?.playlist ?? [])
        .map((media) => media.url)
        .filter((url) => url.startsWith('local:')),
    );

    if (previousCode && !currentCode) {
      clearLocalFiles();
    } else if (currentCode && previousCode === currentCode) {
      for (const url of previousLocalUrls.current) {
        if (!currentUrls.has(url) && !isLocalAdditionPending(url)) {
          releaseLocal(url);
        }
      }
    }

    previousRoomCode.current = currentCode;
    previousLocalUrls.current = currentUrls;
  }, [room?.code, room?.playlist]);

  const [connected, setConnected] = useState(socket.connected);
  const [authMode, setAuthMode] = useState<'login' | 'signup' | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const openAuth = useCallback(() => setAuthMode('login'), []);
  const closeAuth = useCallback(() => setAuthMode(null), []);

  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      try {
        const response = await fetch('/api/auth/me', {
          credentials: 'include',
        });

        if (!response.ok) return;

        const result = await response.json();

        if (!cancelled && result.user) {
          setAuthUser({
            id: result.user.id,
            email: result.user.email,
            displayName: result.user.displayName ?? result.user.display_name ?? '',
            avatarUrl: result.user.avatarUrl ?? result.user.profile_picture ?? null,
          });
        }
      } catch {
        // Keep guest mode available if session restoration fails.
      }
    }

    restoreSession();

    return () => {
      cancelled = true;
    };
  }, []);

  // Detect whether to show the separate mobile landing page.
  const [isMobileLanding, setIsMobileLanding] = useState(
    () => window.matchMedia('(max-width: 767px)').matches,
  );

  const isStandaloneApp = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;

  const [isInstalledPWA, setIsInstalledPWA] = useState(isStandaloneApp);

  useEffect(() => {
    const media = window.matchMedia('(display-mode: standalone)');

    const update = () => {
      setIsInstalledPWA(isStandaloneApp());
    };

    media.addEventListener('change', update);
    window.addEventListener('pageshow', update);

    return () => {
      media.removeEventListener('change', update);
      window.removeEventListener('pageshow', update);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');

    const update = () => {
      setIsMobileLanding(media.matches);
    };

    update();
    media.addEventListener('change', update);

    return () => {
      media.removeEventListener('change', update);
    };
  }, []);

  // screen owns the pre-room pages (null is the landing);
  // dialog is only the share overlay now.
  const [screen, setScreen] = useState<EntryMode | null>(() => readRoute().screen);
  const [dialog, setDialog] = useState<'share' | null>(null);
  const [code, setCode] = useState(() => readRoute().code);
  const [entryName, setName] = useState<string | null>(null);
  const name = entryName ?? (authUser?.displayName || identity.name);
  useEffect(() => {
    if (!screen) setName(null);
  }, [screen]);
  const [roomName, setRoomName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ message: string; success: boolean } | null>(null);
  useRoomBack('app', !!authMode || !!dialog, () => {
    if (authMode) closeAuth();
    else setDialog(null);
  });
  const myPhoto = room?.participants.find((person) => person.id === identity.id)?.avatarUrl ?? null;
  const accountPhoto = authUser?.avatarUrl || null;
  useEffect(() => {
    if (!room?.code || !connected || myPhoto === accountPhoto) return;
    // Re-publish after a reconnect and clear the shared photo on logout.
    void request('room:avatar', { avatarUrl: accountPhoto }).catch(() => {
      // People can still show initials when a photo is unavailable.
    });
  }, [room?.code, connected, myPhoto, accountPhoto]);
  const activeCode = useRef('');
  const identityRef = useRef(identity);
  // Where the landing was scrolled when an entry page opened, so Back can
  // hand it back untouched.
  const scrollMemo = useRef(0);
  const previousScreen = useRef(screen);
  const notify = useCallback((message: string, kind?: 'success') => {
    setToast({ message, success: kind === 'success' });
  }, []);
  const closeDialog = useCallback(() => {
    setDialog(null);
    setError('');
  }, []);
  const openEntry = useCallback((next: EntryMode) => {
    scrollMemo.current = window.scrollY;
    history.pushState({}, '', `/${next}`);
    setScreen(next);
    setError('');
    window.scrollTo(0, 0);
  }, []);
  const closeEntry = useCallback(() => {
    history.pushState({}, '', '/');
    setScreen(null);
    setError('');
  }, []);
  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);
  // Returning to the landing from an entry page picks the scroll back up.
  // Fresh loads and anything involving a room keep their own behavior.
  useLayoutEffect(() => {
    const was = previousScreen.current;
    previousScreen.current = screen;
    if (was !== null && screen === null && !room) {
      window.scrollTo(0, scrollMemo.current);
    }
  }, [screen, room]);
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    let restoring = false;

    const connect = async () => {
      if (disposed || restoring || !socket.connected) return;

      const restore =
        activeCode.current || (pathCode() && identityRef.current.name ? pathCode() : '');

      if (!restore) {
        setConnected(true);
        return;
      }

      restoring = true;
      setConnected(false);

      const attemptGeneration = ++generation;
      const connectionId = socket.id;

      const valid = () =>
        !disposed &&
        generation === attemptGeneration &&
        socket.connected &&
        socket.id === connectionId &&
        (activeCode.current || pathCode()) === restore;

      try {
        for (let attempt = 0; valid(); attempt++) {
          try {
            const data = await request<{ room: Room }>('room:join', {
              code: restore,
              identity: identityRef.current,
              call: callState,
            });

            if (!valid()) return;

            activeCode.current = restore;
            setRoom(data.room);
            setScreen(null);
            setDialog(null);
            setConnected(true);
            return;
          } catch (e) {
            if (!valid()) return;

            const message = (e as Error).message;
            const temporary =
              /busy|took too long|too fast|temporarily unavailable|connecting to your room/i.test(message);

            if (temporary) {
              await new Promise(resolve =>
                setTimeout(resolve, Math.min(500 * 2 ** Math.min(attempt, 3), 4000))
              );
              continue;
            }

            activeCode.current = '';
            setRoom(null);
            setScreen('join');
            setError(message);
            setConnected(true);
            return;
          }
        }
      } finally {
        if (generation === attemptGeneration) restoring = false;
      }
    };

    const disconnect = () => {
      generation++;
      restoring = false;
      setConnected(false);
    };

    let probe = 0;
    const recover = () => {
      const ticket = ++probe;
      if (disposed || document.visibilityState !== 'visible' || !navigator.onLine) return;
      // A scheduled reconnect may still be backing off after the phone wakes.
      if (!socket.connected) {
        socket.connect();
        return;
      }
      const roomCode = activeCode.current;
      if (!roomCode) return;
      const id = socket.id;
      // A suspended transport can appear connected until the next heartbeat.
      // Never reset a newer connection or one that received traffic in the meantime.
      const transport = socket.io.engine;
      let responsive = false;
      const received = () => { responsive = true; };
      transport.once('packet', received);
      socket.timeout(1800).emit('clock:ping', {}, (error: Error | null) => {
        transport.off('packet', received);
        if (!error || responsive || disposed || ticket !== probe || socket.id !== id ||
            !socket.connected || activeCode.current !== roomCode ||
            document.visibilityState !== 'visible' || !navigator.onLine) return;
        socket.disconnect().connect();
      });
    };

    // Live updates carry only the latest messages; keep the history received when joining.
    const state = (value: Room) => {
      if (activeCode.current !== value.code) return;

      setRoom((previous) => {
        if (
          activeCode.current !== value.code ||
          !previous ||
          previous.code !== value.code
        ) return previous;
        const known = new Set(value.messages.map((m) => m.id)),
          from = value.messages[0]?.at ?? Infinity;
        const earlier = previous.messages.filter((m) => !known.has(m.id) && m.at <= from);
        return { ...value, messages: [...earlier, ...value.messages] };
      });
    };
    // Play, pause, and seek arrive on their own, without the rest of the room.
    const played = ({ playback, currentId }: Pick<Room, 'playback' | 'currentId'>) =>
      setRoom((previous) =>
        previous &&
        activeCode.current === previous.code &&
        previous.currentId === currentId &&
        playback.updatedAt >= previous.playback.updatedAt
          ? { ...previous, playback }
          : previous,
      );
    const ended = ({ message }: { message: string }) => {
      generation++;
      restoring = false;
      activeCode.current = '';
      setRoom(null);
      setScreen(null);
      setDialog(null);
      history.pushState({}, '', '/');
      notify(message);
    };
    socket.on('connect', connect);
    socket.on('disconnect', disconnect);
    socket.on('room:state', state);
    socket.on('playback:state', played);
    socket.on('room:ended', ended);
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('pageshow', recover);
    window.addEventListener('online', recover);
    socket.connect();
    return () => {
      disposed = true;
      generation++;
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('pageshow', recover);
      window.removeEventListener('online', recover);
      socket.off('connect', connect);
      socket.off('disconnect', disconnect);
      socket.off('room:state', state);
      socket.off('playback:state', played);
      socket.off('room:ended', ended);
      socket.disconnect();
    };
  }, [notify]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    document.documentElement.dataset.theme = room ? 'dark' : 'light';
    document.title = room
      ? `${room.name} · INFLIX`
      : screen === 'create'
        ? 'Create a room · INFLIX'
        : screen === 'join'
          ? 'Join a room · INFLIX'
          : 'INFLIX - A New Dimension of Entertainment';
  }, [room?.name, !!room, screen]);
  useEffect(() => {
    const pop = () => {
      // Back never drops anyone out of a room (stopping the movie and the call): dismiss the top layer first.
      if (activeCode.current) {
        history.pushState({ guard: true }, '', `/room/${activeCode.current}`);
        handleRoomBack();
        return;
      }
      const next = readRoute();
      if (next.code) setCode(next.code);
      setScreen(next.screen);
      setDialog(null);
      setError('');
      if (next.screen) window.scrollTo(0, 0);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  // A spare history entry in the room, so Back lands on it (and asks) instead of leaving the site.
  useEffect(() => {
    if (room?.code && !history.state?.guard) history.pushState({ guard: true }, '', location.href);
  }, [room?.code]);
  async function enter(mode: EntryMode, event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const user = { ...identity, name: name.trim() };
      const result = await request<{ room: Room }>(
        mode === 'create' ? 'room:create' : 'room:join',
        {
          identity: user,
          name: roomName.trim() || 'The Afterhours',
          code: code.toUpperCase().trim(),
        },
      );
      rememberIdentity(user);
      identityRef.current = user;
      setIdentity(user);
      activeCode.current = result.room.code;
      setRoom(result.room);
      setScreen(null);
      history.pushState({}, '', `/room/${result.room.code}`);
      closeDialog();
      window.scrollTo(0, 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    activeCode.current = '';
    setRoom(null);
    setScreen(null);
    history.pushState({}, '', '/');

    try {
      await request('room:leave');
    } catch {
      socket.disconnect();
      socket.connect();
    }
  }

  async function logoutAccount() {
    const response = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });

    if (!response.ok) {
      throw new Error('Could not log out. Please try again.');
    }

    setAuthUser(null);
    notify('You have been logged out.', 'success');
  }

  async function syncRoomName(name: string) {
    if (!activeCode.current) return;
    const user = { ...identityRef.current, name };
    identityRef.current = user;
    setIdentity(user);
    rememberIdentity(user);
    await request('room:rename', { name });
  }
  async function updateAccountName(name: string) {
    const codeAtSave = activeCode.current;
    const cleanName = name.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!cleanName) {
      throw new Error("Name can't be empty.");
    }
    const response = await fetch('/api/auth/display-name', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        (typeof result.error === 'string' && result.error) ||
        (typeof result.error?.message === 'string' && result.error.message) ||
        (typeof result.message === 'string' && result.message) ||
        'Could not update your name.';
      throw new Error(message);
    }
    if (!result.user) {
      throw new Error('The server did not return the updated account.');
    }
    setAuthUser((current) =>
      current
        ? {
            ...current,
            displayName: result.user.displayName ?? result.user.display_name ?? cleanName,
            avatarUrl:
              result.user.avatarUrl ?? result.user.profile_picture ?? current.avatarUrl ?? null,
          }
        : current,
    );
    if (codeAtSave === activeCode.current) {
      try {
        await syncRoomName(result.user.displayName ?? cleanName);
      } catch {
        throw new Error('Account name saved. Reconnect to update your name in People.');
      }
    }
    notify('Your account name has been updated.', 'success');
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify(`${label} copied. Send it to your favorite people!`, 'success');
    } catch {
      notify('Copy is unavailable. Select the link or code to copy it.');
    }
  }
  return (
    <>
      {room ? (
        <Suspense
          fallback={
            <div role="status" className="room-loading">
              <LoaderCircle className="spin" size={22} aria-label="Loading room" />
            </div>
          }
        >
          <WatchRoom
            onAuth={setAuthMode}
            authOpen={!!authMode}
            room={room}
            identity={identity}
            connected={connected}
            onShare={() => setDialog('share')}
            onLeave={leave}
            notify={notify}
            authUser={authUser}
            onAccountLogout={logoutAccount}
            onAccountNameChange={updateAccountName}
          />
        </Suspense>
      ) : (
        <>
          {/* The landing stays mounted underneath an entry page, so its scroll
              and state survive the round trip; it is only hidden, never gone. */}
          <div hidden={screen !== null}>
            {isMobileLanding ? (
              isInstalledPWA ? (
                <MobileHome
                  onCreate={() => openEntry('create')}
                  onJoin={() => openEntry('join')}
                  onSignIn={openAuth}
                  authUser={authUser}
                  onAccountLogout={logoutAccount}
                />
              ) : (
                <MobileLanding
                  onCreate={() => openEntry('create')}
                  onJoin={() => openEntry('join')}
                  onLogin={openAuth}
                  onSignUp={openAuth}
                  authUser={authUser}
                  onAccountLogout={logoutAccount}
                />
              )
            ) : (
              <Landing
                onCreate={() => openEntry('create')}
                onJoin={() => openEntry('join')}
                onSignIn={openAuth}
                user={authUser}
              />
            )}
          </div>
          {screen === null && !room && <FeedbackWidget />}
          {screen && (
            <EntryScreen
              mode={screen}
              name={name}
              roomName={roomName}
              code={code}
              busy={busy}
              error={error}
              connected={connected}
              onName={setName}
              onRoomName={setRoomName}
              onCode={setCode}
              onSubmit={(event) => enter(screen, event)}
              onSwitch={() => openEntry(screen === 'create' ? 'join' : 'create')}
              onBack={closeEntry}
            />
          )}
        </>
      )}
      {dialog === 'share' && room && (
        <Modal
          title={room.locked ? 'Room locked' : 'Better with your people.'}
          subtitle={
            room.locked
              ? room.hostId === identity.id
                ? 'Unlock the room in Settings to invite new guests. Returning guests can still join.'
                : 'Only returning guests can join. Ask the host to unlock the room to invite someone new.'
              : 'Send an invite. Save them a seat.'
          }
          onClose={closeDialog}
          className="share-modal"
          showSymbol={false}
        >
          {!room.locked && (
            <>
              <div className="share-code">
                <span>YOUR ROOM CODE</span>
                <strong>{room.code}</strong>
                <button className="button secondary" onClick={() => copy(room.code, 'Room code')}>
                  <Copy size={16} />
                  Copy code
                </button>
              </div>
              <label>
                Or share the link
                <div className="input-action">
                  <input readOnly value={`${location.origin}/room/${room.code}`} />
                  <button
                    className="icon-button"
                    aria-label="Copy invitation link"
                    onClick={() => copy(`${location.origin}/room/${room.code}`, 'Invite link')}
                  >
                    <Link2 size={19} />
                  </button>
                </div>
              </label>
              {typeof navigator.share === 'function' && (
                <button
                  className="button primary wide"
                  onClick={() =>
                    navigator
                      .share({
                        title: `Join ${room.name} on inflix`,
                        url: `${location.origin}/room/${room.code}`,
                      })
                      .catch(() => {})
                  }
                >
                  <Users size={17} />
                  Share invitation
                </button>
              )}
              <div className="modal-footnote">
                <Check size={14} />
                Your friends won’t need an account either.
              </div>
            </>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast.success ? <Check size={18} /> : <Info className="toast-info" size={18} />}
          <span>{toast.message}</span>
        </div>
      )}

      {authMode && (
        <AuthScreen
          initialMode={authMode}
          onClose={closeAuth}
          onAuthenticated={(user) => {
            setAuthUser(user);
            if (user.displayName) {
              void syncRoomName(user.displayName).catch(() =>
                notify('Reconnect to update your name in People.'),
              );
            }
            setAuthMode(null);
            notify(`Welcome, ${user.displayName || user.email}`, 'success');
          }}
        />
      )}
    </>
  );
}
