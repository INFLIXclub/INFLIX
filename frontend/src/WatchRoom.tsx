import "./WatchRoom.css";
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Copy,
  Crown,
  Film,
  Link2,
  ListMusic,
  ListPlus,
  LoaderCircle,
  LogOut,
  MessageCircle,
  Mic,
  MicOff,
  MoreHorizontal,
  Music2,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Smile,
  Upload,
  User,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Brand, Modal } from './components';
import { colorFor, initials, request, socket } from './lib';
import type { Identity, Room } from './types';
import Player from './Player';
import FullscreenChat from './FullscreenChat';
import NoticeStack, { askNotifications, systemNotify, type Notice } from './Notices';
import PersonTile from './PersonTile';
import { useCall } from './useCall';
import { useWakeLock } from './useWakeLock';
import { youtubeId, youtubeTitle } from './youtube';
import { embedFor } from './embeds';
import { checkFile, fileKind, fileTitle, uploadMedia } from './uploads';
import { chooseLocal, localUrl } from './localFiles';

// The four companion panels. Chat is open on arrival, beside the movie; the dock or the
// panel's own tabs switch between them, and the dock's selected item closes the panel again.
const panels = [
  { id: 'chat', icon: MessageCircle, label: 'Chat' },
  { id: 'video', icon: Video, label: 'Video' },
  { id: 'queue', icon: ListMusic, label: 'Queue' },
  { id: 'people', icon: Users, label: 'People' },
] as const;

type PanelId = (typeof panels)[number]['id'];

// Longer than the panel's slide (see --rm-dur in styles.css), so its content stays put until
// the panel has finished leaving.
const PANEL_EXIT_MS = 450;

export default function WatchRoom({
  room,
  identity,
  connected,
  askLeave,
  onShare,
  onLeave,
  notify,
}: {
  room: Room;
  identity: Identity;
  connected: boolean;
  askLeave: number;
  onShare: () => void;
  onLeave: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const isHost = room.hostId === identity.id;
  const canControl = connected && (isHost || room.everyoneControls);
  const canAdd = canControl || (connected && (room.queueAccess ?? []).includes(identity.id));
  const [panel, setPanel] = useState<PanelId | null>(null);
  // Which panel's content is on screen: the open one or, while the drawer slides away, the one
  // that was just closed. It is released shortly after, so a closed panel costs nothing.
  const [lastPanel, setLastPanel] = useState<PanelId | null>(null);
  const view = panel ?? lastPanel;
  useEffect(() => {
    if (panel) {
      setLastPanel(panel);
      return;
    }
    const timer = setTimeout(() => setLastPanel(null), PANEL_EXIT_MS);
    return () => clearTimeout(timer);
  }, [panel]);
  const [modal, setModal] = useState<'media' | 'settings' | 'leave' | 'close' | null>(null);
  const [mediaTab, setMediaTab] = useState<'link' | 'file' | 'local'>('link');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [mediaTitle, setMediaTitle] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaKind, setMediaKind] = useState<'video' | 'audio'>('video');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [showReactions, setShowReactions] = useState(false);
  const [speakers, setSpeakers] = useState(true);
  const [reactions, setReactions] = useState<{ id: string; emoji: string; name: string }[]>([]);
  const isYouTubeLink = !!youtubeId(mediaUrl.trim());
  // Plays in a site's own embedded player (YouTube, Vimeo, Facebook, Twitch).
  const isEmbedLink = isYouTubeLink || !!embedFor(mediaUrl.trim());
  useEffect(() => {
    const url = mediaUrl.trim();
    if (!youtubeId(url)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      youtubeTitle(url, controller.signal)
        .then((title) => {
          if (title) setMediaTitle((current) => current || title);
        })
        .catch(() => {
          /* the viewer can type a title themselves */
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [mediaUrl]);
  const chatEnd = useRef<HTMLDivElement>(null);
  const call = useCall(identity.id, room.participants, notify);
  const joinCall = () => {
    askNotifications();
    void call.toggleMic();
  };
  const joinCallRef = useRef(joinCall);
  joinCallRef.current = joinCall;
  // Pop-ups for a new message while the chat is out of sight, and for friends on the call.
  const [notices, setNotices] = useState<Notice[]>([]);
  const noticeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dismiss = useCallback((id: string) => {
    clearTimeout(noticeTimers.current.get(id));
    noticeTimers.current.delete(id);
    setNotices((shown) => shown.filter((n) => n.id !== id));
  }, []);
  const pushNotice = useCallback(
    (notice: Notice, ms: number) => {
      setNotices((shown) => [...shown.filter((n) => n.id !== notice.id), notice].slice(-3));
      clearTimeout(noticeTimers.current.get(notice.id));
      noticeTimers.current.set(
        notice.id,
        setTimeout(() => dismiss(notice.id), ms),
      );
    },
    [dismiss],
  );
  useEffect(() => {
    const timers = noticeTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);
  const [fullscreen, setFullscreen] = useState(false);
  const chatVisible = !fullscreen && panel === 'chat';
  const chatVisibleRef = useRef(chatVisible);
  chatVisibleRef.current = chatVisible;
  const [unread, setUnread] = useState(0);
  const openChat = useCallback(() => setPanel('chat'), []);
  useEffect(() => {
    if (!chatVisible) return;
    setUnread(0);
    setNotices((shown) => shown.filter((n) => n.kind !== 'chat'));
  }, [chatVisible]);
  const knownMessages = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = knownMessages.current;
    knownMessages.current = new Set(room.messages.map((m) => m.id));
    // The messages already there on arriving are history, not news.
    if (!known) return;
    const fresh = room.messages.filter(
      (m) => !known.has(m.id) && !m.system && m.personId !== identity.id,
    );
    for (const message of fresh) {
      systemNotify(message.name, message.text, 'inflix-chat');
      if (chatVisibleRef.current) continue;
      setUnread((count) => count + 1);
      pushNotice(
        {
          id: `chat-${message.id}`,
          kind: 'chat',
          title: message.name,
          text: message.text,
          open: openChat,
        },
        6000,
      );
    }
  }, [room.messages, identity.id, pushNotice, openChat]);
  const callerIds = room.participants
    .filter((p) => p.inCall && p.online && p.id !== identity.id)
    .map((p) => p.id)
    .join();
  const knownCallers = useRef<Set<string> | null>(null);
  useEffect(() => {
    const callers = room.participants.filter((p) => p.inCall && p.online && p.id !== identity.id);
    const known = knownCallers.current;
    knownCallers.current = new Set(callers.map((p) => p.id));
    // On arriving, it's who is already on the call; after that, whoever joins it.
    const joined = known ? callers.filter((p) => !known.has(p.id)) : callers;
    if (!joined.length) return;
    const names =
      joined.length === 1
        ? joined[0].name
        : joined.length === 2
          ? `${joined[0].name} and ${joined[1].name}`
          : `${joined[0].name} and ${joined.length - 1} others`;
    const title = known
      ? `${names} joined the call`
      : `${names} ${joined.length === 1 ? 'is' : 'are'} on the call`;
    const text = call.inCall ? 'Say hello!' : 'Join to talk while you watch.';
    systemNotify(title, text, 'inflix-call');
    pushNotice(
      {
        id: 'call',
        kind: 'call',
        title,
        text,
        action: call.inCall ? undefined : { label: 'Join', run: () => joinCallRef.current() },
      },
      9000,
    );
    // Only who is on the call matters here, not everything else about each person.
  }, [callerIds]);
  // Once they're on the call themselves, there's nothing to join.
  useEffect(() => {
    if (call.inCall) setNotices((shown) => shown.filter((n) => !n.action));
  }, [call.inCall]);
  // Back was pressed: ask before leaving (the movie and the call keep going meanwhile).
  useEffect(() => {
    if (askLeave) setModal('leave');
  }, [askLeave]);
  useWakeLock((!!room.currentId && room.playback.playing) || call.inCall);
  const closeModal = useCallback(() => {
    setModal(null);
    setFormError('');
  }, []);
  const online = room.participants.filter((p) => p.online).length;
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [room.messages.length, panel]);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const react = (reaction: { id: string; emoji: string; name: string }) => {
      setReactions((previous) => [...previous.slice(-8), reaction]);
      const timer = setTimeout(() => {
        setReactions((previous) => previous.filter((r) => r.id !== reaction.id));
        timers.delete(timer);
      }, 3500);
      timers.add(timer);
    };
    socket.on('reaction', react);
    return () => {
      socket.off('reaction', react);
      timers.forEach(clearTimeout);
    };
  }, []);
  // Escape steps out of the panel — but never out from under an open dialog, never while the
  // movie owns the whole window, never while someone is typing in a field, and an open
  // person menu closes first.
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || modal !== null || fullscreen) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const menu = document.querySelector('.person-menu[open]');
      if (menu) return menu.removeAttribute('open');
      setPanel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel, modal, fullscreen]);
  async function action(event: string, data: unknown = {}) {
    try {
      await request(event, data);
    } catch (e) {
      notify((e as Error).message);
    }
  }
  async function sendText(text: string) {
    askNotifications();
    try {
      await request('chat:send', { text });
      return true;
    } catch (e) {
      notify((e as Error).message);
      return false;
    }
  }
  const tile = (person: (typeof room.participants)[number], silent = false) => (
    <PersonTile
      key={person.id}
      person={person}
      me={person.id === identity.id}
      host={person.id === room.hostId}
      stream={person.id === identity.id ? call.localStream : call.streams[person.id]}
      speakers={speakers}
      failed={call.failedPeers.includes(person.id)}
      silent={silent}
    />
  );
  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.trim() || sending) return;
    askNotifications();
    setSending(true);
    try {
      await request('chat:send', { text: draft.trim() });
      setDraft('');
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function addMedia(data: { title: string; url: string; kind: 'video' | 'audio' }) {
    setBusy(true);
    setFormError('');
    try {
      await request('media:add', data);
      setMediaUrl('');
      setMediaTitle('');
      closeModal();
      setPanel('queue');
      notify('Added to your shared queue.');
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function shareFile() {
    if (!mediaFile || busy) return;
    if (!canAdd) {
      setFormError('Ask the host to let you add to the queue.');
      return;
    }
    setBusy(true);
    setFormError('');
    setProgress(0);
    try {
      const { url, kind } = await uploadMedia(
        mediaFile,
        { code: room.code, id: identity.id, token: identity.token },
        setProgress,
      );
      setMediaFile(null);
      await addMedia({ title: mediaTitle.trim() || fileTitle(mediaFile), url, kind });
    } catch (e) {
      setFormError((e as Error).message);
      setBusy(false);
    } finally {
      setProgress(null);
    }
  }
  // Plays from this device without uploading, and streams from it to everyone else as they watch.
  async function playLocal() {
    const kind = mediaFile && fileKind(mediaFile);
    if (!mediaFile || !kind || busy) return;
    const url = localUrl(mediaFile);
    chooseLocal(url, mediaFile);
    await addMedia({ title: mediaTitle.trim() || fileTitle(mediaFile), url, kind });
  }
  const add = () => {
    setMediaFile(null);
    setMediaTab('link');
    setFormError('');
    setModal('media');
  };
  return (
    <div className={`watch-app ${panel ? 'with-panel' : ''}`}>
      {/* Watch rooms are built for real screens. A window too small to be usable gets a
          quiet notice while the room itself stays connected underneath — widen the window
          and the cinema is exactly where you left it. */}
      <div className="desktop-gate" role="status">
        <span className="gate-mark">INFLIX</span>
        <h2>Made for bigger screens.</h2>
        <p>
          Watch rooms are designed for the whole view. Open INFLIX in a wider window to settle
          in — the movie is worth it.
        </p>
      </div>
      <header className="room-header">
        <Brand flat onClick={() => setModal('leave')} />
        <span className="header-separator" aria-hidden="true" />
        <div className="room-heading">
          <span>{room.name}</span>
          <small>
            <User size={11} />
            {online} of 8
          </small>
        </div>
        <div className="room-header-actions">
          <button
            className="room-code"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(room.code);
                notify('Room code copied.');
              } catch {
                onShare();
              }
            }}
            title="Copy room code"
          >
            {room.code}
            <Copy size={13} />
          </button>
          <button
            className="icon-button"
            onClick={onShare}
            aria-label="Invite friends"
            title="Invite friends"
          >
            <UserPlus size={18} strokeWidth={1.75} />
          </button>
          {isHost && (
            <button
              className="icon-button settings-button"
              onClick={() => setModal('settings')}
              aria-label="Room settings"
              title="Room settings"
            >
              <Settings size={18} strokeWidth={1.75} />
            </button>
          )}
          <button
            className="icon-button leave-button"
            onClick={() => setModal('leave')}
            aria-label="Leave room"
            title="Leave room"
          >
            <LogOut size={18} strokeWidth={1.75} />
          </button>
        </div>
      </header>
      {!connected && (
        <div className="connection-banner" role="status">
          <LoaderCircle className="spin" size={15} />
          Reconnecting… Your seat is saved. Playback will catch up when you’re back.
        </div>
      )}
      <main className="watch-stage">
        {/* Call sound lives here, always mounted, whether or not any panel is
            open. The tiles in the Video panel play no sound, so nobody is
            ever heard twice; these hidden ones are where voices come from. */}
        <div className="call-audio-anchors" aria-hidden="true">
          {room.participants.map((person) => tile(person))}
        </div>
        <Player
          room={room}
          meId={identity.id}
          isHost={isHost}
          canControl={canControl}
          canAdd={canAdd}
          onAdd={add}
          notify={notify}
          onFullscreen={setFullscreen}
          overlay={
            <FullscreenChat
              notices={notices}
              dismiss={dismiss}
              messages={room.messages}
              meId={identity.id}
              connected={connected}
              reactions={reactions}
              onSend={sendText}
              onReact={(emoji) => void action('reaction:send', { emoji })}
            />
          }
        />
      </main>
      {/* One companion panel at a time, docked beside the movie. It stays
          mounted once opened, so switching panels never disturbs playback. */}
      <aside
        className={`room-drawer ${panel ? 'open' : ''}`}
        data-panel={panel ?? ''}
        aria-hidden={!panel}
        inert={!panel}
      >
        <div className="drawer-card">
          <div className="drawer-head">
            <div className="drawer-tabs" role="tablist" aria-label="Room panels">
              {panels.map((tab) => (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={panel === tab.id}
                  className={panel === tab.id ? 'active' : ''}
                  onClick={() => setPanel(tab.id)}
                >
                  <tab.icon size={15} />
                  {tab.label}
                  {tab.id === 'chat' && unread > 0 && (
                    <small aria-label={`${unread} unread`}>{unread}</small>
                  )}
                </button>
              ))}
            </div>
            <button
              className="icon-button drawer-close"
              onClick={() => setPanel(null)}
              aria-label="Close panel"
            >
              <X size={18} />
            </button>
          </div>
          {view === 'chat' && (
            <div className="chat-panel" role="tabpanel">
              <div className="chat-messages" aria-live="polite" aria-relevant="additions">
                {room.messages.map((message) =>
                  message.system ? (
                    <div className="system-message" key={message.id}>
                      <span />
                      {message.text}
                    </div>
                  ) : (
                    <div
                      className={`chat-message ${message.personId === identity.id ? 'own' : ''}`}
                      key={message.id}
                    >
                      <span className={`message-avatar ${colorFor(message.name)}`}>
                        {initials(message.name)}
                      </span>
                      <div>
                        <div className="message-meta">
                          <strong>
                            {message.name}
                            {message.personId === identity.id && <small> you</small>}
                          </strong>
                          <time>
                            {new Date(message.at).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </time>
                        </div>
                        <p>{message.text}</p>
                      </div>
                    </div>
                  ),
                )}
                <div ref={chatEnd} />
              </div>
              <div className="chat-composer-wrap">
                {showReactions && (
                  <div className="emoji-picker">
                    {['❤️', '😂', '🔥', '👏', '🍿', '✨'].map((emoji) => (
                      <button
                        key={emoji}
                        onClick={() => {
                          void action('reaction:send', { emoji });
                          setShowReactions(false);
                        }}
                        aria-label={`React ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
                <form className="chat-composer" onSubmit={send}>
                  <input
                    aria-label="Message your room"
                    placeholder="Add to the conversation…"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={1500}
                    disabled={!connected}
                  />
                  <button
                    className="icon-button"
                    type="button"
                    onClick={() => setShowReactions(!showReactions)}
                    aria-label="Send a reaction"
                    aria-expanded={showReactions}
                  >
                    <Smile size={19} />
                  </button>
                  <button
                    className="send-message"
                    type="submit"
                    aria-label="Send message"
                    disabled={!draft.trim() || sending || !connected}
                  >
                    {sending ? <LoaderCircle size={17} className="spin" /> : <Send size={17} />}
                  </button>
                </form>
              </div>
            </div>
          )}
          {view === 'video' && (
            // Friends' cameras beside the movie. Their sound already plays from
            // the room's hidden anchors, so these tiles stay silent.
            <div
              className={`video-panel ${room.participants.length <= 3 ? 'compact-roster' : ''}`}
              role="tabpanel"
            >
              {room.participants.map((person) => tile(person, true))}
              {!call.inCall && (
                <p className="video-panel-note">
                  Join the call to see and hear each other while you watch.
                </p>
              )}
            </div>
          )}
          {view === 'queue' && (
            <div className="queue-panel" role="tabpanel">
              <div className="panel-title">
                <div>
                  <h3>
                    Queue <span className="queue-count">({room.playlist.length})</span>
                  </h3>
                  <p>Shared watchlist for this room</p>
                </div>
                {canAdd && (
                  <button className="button dark-secondary small" onClick={add}>
                    <Plus size={15} />
                    <span>Add media</span>
                  </button>
                )}
              </div>
              {room.playlist.length ? (
                <div className="queue-list">
                  {room.playlist.map((media) => {
                    // Real art where the source provides it (YouTube); a quiet
                    // placeholder for everything else. Nothing is invented.
                    const thumb = youtubeId(media.url)
                      ? `https://i.ytimg.com/vi/${youtubeId(media.url)}/mqdefault.jpg`
                      : null;
                    return (
                      <div
                        className={`queue-item ${media.id === room.currentId ? 'current' : ''}`}
                        key={media.id}
                      >
                        <button
                          className="queue-select"
                          disabled={!canControl}
                          onClick={() => action('media:select', { id: media.id })}
                        >
                          <span className="queue-art">
                            {media.kind === 'audio' ? <Music2 size={20} /> : <Film size={20} />}
                            {thumb && (
                              <img
                                src={thumb}
                                alt=""
                                loading="lazy"
                                onError={(e) => e.currentTarget.remove()}
                              />
                            )}
                            {media.id === room.currentId && (
                              <span className="equalizer" aria-hidden="true">
                                <i />
                                <i />
                                <i />
                              </span>
                            )}
                          </span>
                          <span className="queue-info">
                            <strong>{media.title}</strong>
                            <small>
                              {media.id === room.currentId
                                ? 'Now playing'
                                : media.kind === 'audio'
                                  ? 'Music'
                                  : 'Video'}
                            </small>
                          </span>
                        </button>
                        {canControl && (
                          <button
                            className="icon-button"
                            onClick={() => action('media:remove', { id: media.id })}
                            aria-label={`Remove ${media.title}`}
                          >
                            <X size={15} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="panel-empty">
                  <ListMusic size={35} strokeWidth={1.2} />
                  <h3>The night is a blank canvas.</h3>
                  <p>
                    {canAdd
                      ? 'Add a video, a song, or a live stream to your shared queue.'
                      : 'Your host will add something to the queue soon.'}
                  </p>
                  {canAdd && (
                    <button className="button primary small" onClick={add}>
                      <Plus size={15} />
                      Add the first one
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {view === 'people' && (
            <div className="participants-panel" role="tabpanel">
              <div className="panel-title">
                <div>
                  <h3>Good company</h3>
                  <p>{online} of 8 seats filled</p>
                </div>
                <button className="icon-button" onClick={onShare} aria-label="Invite friends">
                  <UserPlus size={20} />
                </button>
              </div>
              {room.participants.map((person) => (
                <div className="participant-row" key={person.id}>
                  <span className={`message-avatar ${colorFor(person.name)}`}>
                    {initials(person.name)}
                    <i className={person.online ? 'online' : ''} />
                  </span>
                  <div className="participant-name">
                    <strong>
                      {person.name}
                      {person.id === identity.id && <small> (you)</small>}
                    </strong>
                    <span>
                      {person.id === room.hostId ? (
                        <>
                          <Crown size={11} />
                          Room host
                        </>
                      ) : !person.online ? (
                        'Reconnecting…'
                      ) : (room.queueAccess ?? []).includes(person.id) ? (
                        <>
                          <ListPlus size={11} />
                          Can add to the queue
                        </>
                      ) : person.inCall ? (
                        'In the call'
                      ) : (
                        'Here for the good times'
                      )}
                    </span>
                  </div>
                  <div className="participant-status">
                    {person.mic ? <Mic size={14} /> : <MicOff size={14} />}
                    {person.camera ? <Video size={14} /> : <VideoOff size={14} />}
                  </div>
                  {isHost && person.id !== identity.id && (
                    <details
                      className="person-menu"
                      // Close the menu once one of its actions is chosen.
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button'))
                          e.currentTarget.removeAttribute('open');
                      }}
                    >
                      <summary aria-label={`Manage ${person.name}`}>
                        <MoreHorizontal size={17} />
                      </summary>
                      <div>
                        <button
                          onClick={() =>
                            action('room:queue-access', {
                              id: person.id,
                              allowed: !(room.queueAccess ?? []).includes(person.id),
                            })
                          }
                        >
                          <ListPlus size={13} />
                          {(room.queueAccess ?? []).includes(person.id)
                            ? 'Stop queue access'
                            : 'Let them add to queue'}
                        </button>
                        <button onClick={() => action('room:transfer', { id: person.id })}>
                          <Crown size={13} />
                          Make host
                        </button>
                        <button
                          className="danger-text"
                          onClick={() => action('room:kick', { id: person.id })}
                        >
                          <LogOut size={13} />
                          Remove
                        </button>
                      </div>
                    </details>
                  )}
                </div>
              ))}
              <button className="button dark-secondary wide" onClick={onShare}>
                <UserPlus size={16} />
                Invite your people
              </button>
              <div className="privacy-note">
                <ShieldCheck size={20} />
                <strong>A room just for you.</strong>
                <p>
                  Only people with your invitation can join.
                  {room.locked
                    ? ' Your room is currently locked.'
                    : ' Your host can lock the room anytime.'}
                </p>
              </div>
            </div>
          )}
        </div>
      </aside>
      <nav className="room-dock" aria-label="Room controls">
        <div className="dock-group">
          {panels.map((p) => (
            <button
              key={p.id}
              className={`dock-button ${panel === p.id ? 'active' : ''}`}
              onClick={() => setPanel(panel === p.id ? null : p.id)}
              aria-pressed={panel === p.id}
              title={p.label}
            >
              <p.icon size={19} strokeWidth={1.75} />
              <span>{p.label}</span>
              {p.id === 'chat' && unread > 0 && (
                <small className="dock-badge" aria-label={`${unread} unread`}>
                  {unread > 9 ? '9+' : unread}
                </small>
              )}
            </button>
          ))}
        </div>
        <div className="dock-device-pill">
          <button
            className={`dock-icon ${call.mic ? 'on' : ''}`}
            onClick={call.toggleMic}
            disabled={call.busy || !connected}
            title={
              call.mic
                ? 'Mute microphone'
                : call.inCall
                  ? 'Unmute microphone'
                  : 'Turn on your microphone to join'
            }
            aria-label={
              call.mic
                ? 'Mute microphone'
                : call.inCall
                  ? 'Unmute microphone'
                  : 'Join with your microphone'
            }
          >
            {call.busy ? (
              <LoaderCircle className="spin" size={18} />
            ) : call.mic ? (
              <Mic size={18} />
            ) : (
              <MicOff size={18} />
            )}
          </button>
          <button
            className={`dock-icon ${call.camera ? 'on' : ''}`}
            onClick={call.toggleCamera}
            disabled={call.busy || !connected}
            title={call.camera ? 'Turn camera off' : 'Turn camera on'}
            aria-label={call.camera ? 'Turn camera off' : 'Turn camera on'}
          >
            {call.camera ? <Video size={18} /> : <VideoOff size={18} />}
          </button>
          <button
            className={`dock-icon ${speakers ? '' : 'muted'}`}
            onClick={() => setSpeakers(!speakers)}
            title={speakers ? 'Mute call audio' : 'Unmute call audio'}
            aria-label={speakers ? 'Mute call audio' : 'Unmute call audio'}
          >
            {speakers ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
        </div>
      </nav>
      {!fullscreen && <NoticeStack notices={notices} dismiss={dismiss} />}
      <div className="floating-reactions" aria-live="polite">
        {reactions.map((reaction, index) => (
          <span key={reaction.id} style={{ left: `${15 + (index % 5) * 16}%` }}>
            <span>{reaction.emoji}</span>
            <small>{reaction.name}</small>
          </span>
        ))}
      </div>
      {modal === 'media' && (
        <Modal
          title="What’s the mood tonight?"
          subtitle="A great watch. A favorite song. Something worth sharing."
          onClose={closeModal}
        >
          <div className="entry-tabs">
            <button
              className={mediaTab === 'link' ? 'active' : ''}
              onClick={() => setMediaTab('link')}
            >
              <Link2 size={15} />
              Paste a link
            </button>
            <button
              className={mediaTab === 'file' ? 'active' : ''}
              onClick={() => {
                setMediaTab('file');
                setMediaFile(null);
                setFormError('');
              }}
            >
              <Upload size={15} />
              From your device
            </button>
            <button
              className={mediaTab === 'local' ? 'active' : ''}
              onClick={() => {
                setMediaTab('local');
                setMediaFile(null);
                setFormError('');
              }}
            >
              <Film size={15} />
              Play without uploading
            </button>
          </div>
          {mediaTab === 'link' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void addMedia({
                  title: mediaTitle.trim(),
                  url: mediaUrl.trim(),
                  kind: isEmbedLink ? 'video' : mediaKind,
                });
              }}
            >
              <label>
                Media link
                <input
                  type="url"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder="https://example.com/a-great-movie.mp4"
                  maxLength={2048}
                  required
                />
                <small>
                  YouTube, Vimeo, Facebook, or Twitch links, or any direct video, audio, or HLS
                  (.m3u8) link. The source must allow playback in your browser.
                </small>
              </label>
              <label>
                Give it a title
                <input
                  value={mediaTitle}
                  onChange={(e) => setMediaTitle(e.target.value)}
                  placeholder="Something everyone should see"
                  required
                  maxLength={100}
                />
              </label>
              {!isEmbedLink && (
                <label>
                  Type
                  <select
                    value={mediaKind}
                    onChange={(e) => setMediaKind(e.target.value as 'video' | 'audio')}
                  >
                    <option value="video">Video / live stream</option>
                    <option value="audio">Music / audio</option>
                  </select>
                </label>
              )}
              <p className="source-note">
                {isYouTubeLink
                  ? 'Plays in YouTube’s player for everyone. Videos whose owners block embedding won’t play here.'
                  : isEmbedLink
                    ? 'Plays in that site’s own player for everyone. Videos whose owners block embedding won’t play here.'
                    : 'Subscription streaming services aren’t supported. Everyone streams directly from the source.'}
              </p>
              {formError && (
                <p className="form-error" role="alert">
                  {formError}
                </p>
              )}
              <button className="button primary wide" disabled={busy}>
                {busy ? (
                  <LoaderCircle className="spin" size={18} />
                ) : (
                  <>
                    <Plus size={17} />
                    Add to our queue
                  </>
                )}
              </button>
            </form>
          ) : mediaTab === 'file' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void shareFile();
              }}
            >
              <label>
                Video or song
                <input
                  type="file"
                  accept="video/*,audio/*"
                  disabled={busy}
                  required
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    const problem = file ? checkFile(file) : '';
                    setFormError(problem);
                    setMediaFile(problem ? null : file);
                    if (problem) e.target.value = '';
                    else if (file) setMediaTitle(fileTitle(file));
                  }}
                />
                <small>
                  Up to 100 MB. MP4, WebM, MP3, M4A, and other formats your browser can play.
                </small>
              </label>
              <label>
                Give it a title
                <input
                  value={mediaTitle}
                  onChange={(e) => setMediaTitle(e.target.value)}
                  placeholder="Something everyone should see"
                  required
                  maxLength={100}
                />
              </label>
              <p className="source-note">
                It’s uploaded once and streamed to everyone in this room, then deleted when it
                leaves the queue or the room closes.
              </p>
              {progress !== null && (
                <div
                  className="upload-progress"
                  role="progressbar"
                  aria-label="Upload progress"
                  aria-valuenow={progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span style={{ width: `${progress}%` }} />
                </div>
              )}
              {formError && (
                <p className="form-error" role="alert">
                  {formError}
                </p>
              )}
              <button className="button primary wide" disabled={busy || !mediaFile}>
                {busy ? (
                  <>
                    <LoaderCircle className="spin" size={18} />
                    {progress !== null ? `Uploading… ${progress}%` : null}
                  </>
                ) : (
                  <>
                    <Upload size={17} />
                    Upload and add to our queue
                  </>
                )}
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void playLocal();
              }}
            >
              <label>
                Video or song
                <input
                  type="file"
                  accept="video/*,audio/*"
                  disabled={busy}
                  required
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    const problem = file && !fileKind(file) ? 'Choose a video or audio file.' : '';
                    setFormError(problem);
                    setMediaFile(problem ? null : file);
                    if (problem) e.target.value = '';
                    else if (file) setMediaTitle(fileTitle(file));
                  }}
                />
                <small>
                  Any size. MP4, WebM, MP3, M4A, and other formats your browser can play.
                </small>
              </label>
              <label>
                Give it a title
                <input
                  value={mediaTitle}
                  onChange={(e) => setMediaTitle(e.target.value)}
                  placeholder="Something everyone should see"
                  required
                  maxLength={100}
                />
              </label>
              <p className="source-note">
                No waiting for an upload: it starts right away and streams from your device to
                everyone in the room as you watch, in sync. Keep this page open while it plays.
              </p>
              {formError && (
                <p className="form-error" role="alert">
                  {formError}
                </p>
              )}
              <button className="button primary wide" disabled={busy || !mediaFile}>
                {busy ? (
                  <LoaderCircle className="spin" size={18} />
                ) : (
                  <>
                    <Plus size={17} />
                    Add to our queue
                  </>
                )}
              </button>
            </form>
          )}
        </Modal>
      )}
      {modal === 'settings' && isHost && (
        <Modal
          title="Your room. Your rules."
          subtitle="Keep the good times comfortable for everyone."
          onClose={closeModal}
        >
          <div className="setting-row">
            <span>
              <strong>Everyone gets the remote</strong>
              <small>Let friends play, pause, and choose media.</small>
            </span>
            <button
              className={`toggle ${room.everyoneControls ? 'on' : ''}`}
              role="switch"
              aria-checked={room.everyoneControls}
              aria-label="Everyone can control playback"
              onClick={() => action('room:settings', { everyoneControls: !room.everyoneControls })}
            >
              <i />
            </button>
          </div>
          <div className="setting-row">
            <span>
              <strong>Lock the room</strong>
              <small>Keep new guests from joining. Reconnecting friends keep their seat.</small>
            </span>
            <button
              className={`toggle ${room.locked ? 'on' : ''}`}
              role="switch"
              aria-checked={room.locked}
              aria-label="Lock room"
              onClick={() => action('room:settings', { locked: !room.locked })}
            >
              <i />
            </button>
          </div>
          <div className="settings-info">
            <Crown size={18} />
            <p>
              You’re the host. You can hand over hosting or remove a participant in the People tab.
            </p>
          </div>
          <button className="button danger wide" onClick={() => setModal('close')}>
            <LogOut size={17} />
            End room for everyone
          </button>
        </Modal>
      )}
      {(modal === 'leave' || modal === 'close') && (
        <Modal
          title={modal === 'close' ? 'Call it a night?' : 'Heading out?'}
          subtitle={
            modal === 'close'
              ? 'This closes the room for everyone. The chat and queue will be cleared.'
              : isHost && online > 1
                ? 'Your friends can keep watching. Another participant will become the host.'
                : 'You can come back with the same room link while the room is active.'
          }
          onClose={closeModal}
        >
          <div className="confirm-actions">
            <button className="button secondary" onClick={closeModal}>
              Stay a little longer
            </button>
            <button
              className="button primary"
              onClick={async () => {
                if (modal === 'close') await action('room:close');
                else {
                  call.leave();
                  await onLeave();
                }
              }}
            >
              {modal === 'close' ? 'End room' : 'Leave room'}
              <ArrowRight size={16} />
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}