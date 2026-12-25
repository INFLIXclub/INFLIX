import { useRoomBack } from './useRoomBack';
import ReactionLayer from './ReactionBurst';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Upload,
  Camera,
  Sparkles,
  Film,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Music2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type Hls from 'hls.js';
import InflixAI from './InflixAI';
import { request, socket, time } from './lib';
import { chooseLocal, chosenLocal, localFile, onLocalChange } from './localFiles';
import { createEmbedEngine, embedFor, isSyncedEmbed, isAdultEmbed } from './embeds';
import { onStreamChange, shareFiles, streamWaiting, watchFile } from './fileShare';
import type { DisplayMode, Engine, Identity, Playback, Room } from './types';
import {
  YT_STATE,
  createYouTubeEngine,
  youtubeError,
  youtubeId,
  type YouTubeEngine,
} from './youtube';

const videoEngine = (el: HTMLVideoElement): Engine => ({
  nudges: true,
  ready: () => el.readyState >= 1,
  duration: () => el.duration,
  seekable: () =>
    el.seekable.length ? [el.seekable.start(0), el.seekable.end(el.seekable.length - 1)] : null,
  time: () => el.currentTime,
  seek: (seconds) => {
    el.currentTime = seconds;
  },
  rate: () => el.playbackRate,
  setRate: (rate) => {
    el.playbackRate = rate;
  },
  paused: () => el.paused,
  ended: () => el.ended,
  play: () => el.play(),
  pause: () => el.pause(),
  setVolume: (volume, muted) => {
    el.volume = volume;
    el.muted = muted;
  },
});

// YouTube's names for the picture qualities a viewer can pick.
const QUALITY_LABELS: Record<string, string> = {
  hd2160: '2160p',
  hd1440: '1440p',
  hd1080: '1080p',
  hd720: '720p',
  large: '480p',
};

export default function Player({
  connected,
  room,
  meId,
  identity,
  canControl,
  canAdd,
  isHost,
  onAdd,
  notify,
  overlay,
  onFullscreen,
  onReveal,
  roomPanel = null,
  worldOpen,
}: {
  connected: boolean;
  room: Room;
  meId: string;
  identity: Identity;
  canControl: boolean;
  canAdd: boolean;
  isHost: boolean;
  onAdd: () => void;
  notify: (message: string) => void;
  // Shown over the video in fullscreen (chat).
  overlay?: React.ReactNode;
  onFullscreen?: (on: boolean) => void;
  // Current room sidebar/dock panel. Used only to coordinate mobile AI dismissal.
  roomPanel?: string | null;
  worldOpen: boolean;
  onReveal: (id: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const youtubeRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const state = useRef(room.playback);
  const playbackQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingPlayback = useRef(new Set<symbol>());
  const playbackMounted = useRef(false);

  useEffect(() => {
    playbackMounted.current = true;

    return () => {
      playbackMounted.current = false;
      pendingPlayback.current.clear();
    };
  }, []);
  const confirmedPlayback = useRef({
    roomCode: room.code,
    mediaId: room.currentId,
    playback: room.playback,
  });
  const playbackContext = useRef({
    roomCode: room.code,
    mediaId: room.currentId,
    canControl,
  });
  playbackContext.current = {
    roomCode: room.code,
    mediaId: room.currentId,
    canControl,
  };
  const offset = useRef(room.serverTime - Date.now());
  const clockSamples = useRef<{ rtt: number; offset: number }[]>([]);
  const lastSeek = useRef(0);
  // Whether this device's player has caught up with the room since it loaded. Until then, where
  // it happens to be (the start, after a refresh) isn't anyone's choice and isn't shared.
  const aligned = useRef(false);
  const here = () => (aligned.current ? engineRef.current?.time() : undefined);
  const shownAt = useRef(0);
  const seekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [blocked, setBlockedState] = useState(false);
  const blockedRef = useRef(false);
  const playAttempt = useRef<Engine | null>(null);
  const setBlocked = useCallback((value: boolean) => {
    blockedRef.current = value;
    setBlockedState(value);
  }, []);
  // Playing without sound until the first tap, where the browser wouldn't start it with sound.
  const [silenced, setSilencedState] = useState(false);
  const silencedRef = useRef(false);
  const setSilenced = useCallback((value: boolean) => {
    silencedRef.current = value;
    setSilencedState(value);
  }, []);
  useEffect(() => {
    if (!silenced) return;
    const tapped = () => setSilenced(false);
    document.addEventListener('pointerdown', tapped);
    return () => document.removeEventListener('pointerdown', tapped);
  }, [silenced, setSilenced]);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiButtonVisible, setAiButtonVisible] = useState(true);
  const [aiImage, setAiImage] = useState<File | null>(null);
  const [aiOrigin, setAiOrigin] = useState<{ x: number; y: number } | null>(null);
  const aiTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (worldOpen && aiOpen) {
      setAiOpen(false);
      setAiImage(null);
    }
  }, [worldOpen, aiOpen]);

  const previousRoomPanel = useRef(roomPanel);
  useEffect(() => {
    if (previousRoomPanel.current === roomPanel) return;
    previousRoomPanel.current = roomPanel;
    // On phones, the dock switches the visible room surface. Close AI in the
    // same state update so the selected panel is never left behind the AI layer.
    if (aiOpen && window.matchMedia('(max-width: 640px)').matches) {
      setAiOpen(false);
      setAiImage(null);
    }
  }, [roomPanel, aiOpen]);

  const openAI = useCallback(() => {
    const iconRect = aiTriggerRef.current?.getBoundingClientRect();
    const screenRect = containerRef.current?.querySelector<HTMLElement>('.player-screen')?.getBoundingClientRect();
    if (iconRect) {
      const mobile = window.matchMedia('(max-width: 640px)').matches;
      setAiOrigin({
        x: iconRect.left + iconRect.width / 2 - (mobile ? 0 : screenRect?.left ?? 0),
        y: iconRect.top + iconRect.height / 2 - (mobile ? 0 : screenRect?.top ?? 0),
      });
    }
    setAiOpen(true);
  }, []);
  const aiWakeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  // iPhones can't put a page element in fullscreen, so the player covers the window instead.
  const [pinned, setPinned] = useState(false);
  const isFullscreen = nativeFullscreen || pinned;
  useEffect(() => onFullscreen?.(isFullscreen), [isFullscreen, onFullscreen]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [playback, setPlayback] = useState(room.playback);
  // Picture quality is each viewer's own choice (it depends on their connection), not shared.
  const [quality, setQuality] = useState('auto');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('fill');
  const [qualities, setQualities] = useState<string[]>([]);
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const displayModeRef = useRef(displayMode);
  displayModeRef.current = displayMode;
  const media = room.playlist.find((m) => m.id === room.currentId);
  const videoId = media ? youtubeId(media.url) : null;

  const embed = media && !videoId ? embedFor(media.url) : null;
  // A plain iframe: it has no player API, so it is shown but never synced or driven.
  const plainEmbed = !!embed && !isSyncedEmbed(embed);
  const syncedEmbed = embed && isSyncedEmbed(embed) ? embed : null;
  // Adult sites stay covered on each screen until that viewer chooses to show them.
  const adult = (!!embed && isAdultEmbed(embed)) || !!media?.adult;
  const [revealed, setRevealed] = useState<string | null>(null);
  const covered = adult && revealed !== media?.id;

  const embedded = !!videoId || !!embed;
  // Whoever moves the queue on when something ends: the host, or while the host is away, the
  // first person still here who can control playback. The queue never stalls on a missing host.
  const hostHere = room.participants.some((p) => p.id === room.hostId && p.online);
  const firstHere = room.participants.find((p) => p.online)?.id;
  const advances = canControl && (hostHere ? isHost : firstHere === meId);
  // A file played without uploading: this device's copy, if it has one (whoever added it does).
  const local = media ? localFile(media.url) : null;
  const localSource = useSyncExternalStore(onLocalChange, () =>
    media ? chosenLocal(media.url) : undefined,
  );
  // Otherwise it streams here from the device of whoever added it, while everyone watches.
  const sharerId = local && media?.by !== meId ? media?.by : undefined;
  const sharer = room.participants.find((p) => p.id === sharerId);
  const [stream, setStream] = useState<{ id: string; src: string | null }>();
  // Undefined while it's being set up, and null where this browser can't stream from a friend.
  const streamSrc = !localSource && stream?.id === media?.id ? stream?.src : undefined;
  const streamingRef = useRef(false);
  streamingRef.current = !!streamSrc;
  const appliedStreamTarget = useRef('');
  const unreachable = useSyncExternalStore(onStreamChange, () =>
    media ? streamWaiting(media.id) : false,
  );
  const away = !!streamSrc && unreachable;
  const needsFile = !!local && !localSource && (!sharerId || streamSrc === null || away || !!error);
  const filePrompt = !local
    ? null
    : !sharerId && media?.by
      ? {
          title: 'Choose the file again to carry on.',
          text: `“${local.name}” streams to everyone from this device, so it has to be open here. Nothing is uploaded.`,
        }
      : away && sharer
        ? {
            title: `Waiting for ${sharer.name}’s device…`,
            text: `“${local.name}” streams from ${sharer.name}’s device, which can’t be reached right now. It carries on by itself when they’re back. If you have the file too, choose it to play your own copy.`,
          }
        : away
          ? {
              title: 'The person sharing this has left.',
              text: `“${local.name}” was streaming from their device. If you have the file too, choose it to keep watching.`,
            }
          : error
            ? {
                title: 'We couldn’t stream that one here.',
                text: `If “${local.name}” is on this device too, choose it to play your own copy.`,
              }
            : {
                title: 'This one plays from your own device.',
                text: `Choose “${local.name}” on this device to watch along. Nothing is uploaded, and it stays in sync with everyone.`,
              };
  const streamRetries = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const mediaIdRef = useRef(room.currentId);
  mediaIdRef.current = room.currentId;
  const volumeRef = useRef({ volume, muted });
  volumeRef.current = { volume, muted: muted || silenced };
  const restartAt = useRef(0);
  const recoverLoop = useRef(() => {});
  const endedRef = useRef(() => {});
  recoverLoop.current = () => {
    if (room.playlist.length === 1 && local) endedRef.current();
  };
  endedRef.current = () => {
    if (!advances) return;
    if (room.playlist.length === 1 && media) {
      restartAt.current = Date.now();
      clearTimeout(seekTimer.current);
      // Reset the local clock immediately, before another sync tick seeks back to the end.
      state.current = { ...state.current, playing: true, position: 0, updatedAt: Date.now() + offset.current };
      lastSeek.current = Date.now();
      engineRef.current?.seek(0);
      void update({ playing: true, position: 0 });
    } else void next();
  };
  // YouTube's own controls are off, but its player can still be started or paused on this device
  // alone (its play button while playback is blocked, a headset or notification button): share
  // the owner's play, pause, and seek with everyone, and put anyone else back on the shared position.
  const youtubeActionRef = useRef((_state: number) => {});
  youtubeActionRef.current = (value) => {
    const engine = engineRef.current,
      target = state.current;
    // YouTube pauses itself when the page goes to the background; that isn't the owner's doing.
    if (!engine || document.visibilityState !== 'visible' || Date.now() - shownAt.current < 1500)
      return;
    const playing = value === YT_STATE.PLAYING,
      paused = value === YT_STATE.PAUSED;
    // Our own recent jumps also move the player; don't mistake them for a seek.
    const recentJump = Date.now() - lastSeek.current < 1500;
    const expected =
      target.position +
      (target.playing
        ? (Math.max(0, Date.now() + offset.current - target.updatedAt) / 1000) * target.rate
        : 0);
    const time = engine.time();
    const changed =
      (paused && target.playing) ||
      (playing && !target.playing) ||
      (!recentJump && (paused || playing) && Math.abs(time - expected) > 1.5);
    if (!changed) return;
    if (!canControl) return apply();
    // Not caught up yet: a play or pause is shared, but not this player's position.
    if (!aligned.current) {
      if (playing === target.playing) return apply();
      state.current = {
        ...target,
        playing,
        position: expected,
        updatedAt: Date.now() + offset.current,
      };
      setPlayback(state.current);
      return void update({ playing });
    }
    // Take it on right away, so the sync loop doesn't undo it before the server confirms.
    state.current = { ...target, playing, position: time, updatedAt: Date.now() + offset.current };
    setPlayback(state.current);
    void update({ playing, position: time });
  };
  const apply = useCallback(() => {
    const engine = engineRef.current,
      target = state.current;
    if (!engine || !engine.ready() || (blockedRef.current && target.playing)) return;
    let targetTime =
      target.position +
      (target.playing
        ? (Math.max(0, Date.now() + offset.current - target.updatedAt) / 1000) * target.rate
        : 0);
    const duration = engine.duration(),
      range = engine.seekable();
    if (Number.isFinite(duration)) targetTime = Math.min(targetTime, duration);
    else if (range) targetTime = Math.max(range[0], Math.min(targetTime, range[1]));
    // A live channel (Twitch) has no length and nothing to seek to: there's no position to match.
    else if (duration === Infinity) targetTime = engine.time();
    let drift = targetTime - engine.time();
    const nativePlayback = engine.nudges && !streamingRef.current;
    const alignmentTolerance = nativePlayback ? 0.2 : 1.5;
    const seekCooldown = nativePlayback ? 800 : 2500;
    if (
      !aligned.current &&
      Math.abs(drift) < alignmentTolerance &&
      !engine.syncing?.() &&
      (!target.playing || !engine.paused())
    )
      aligned.current = true;
    // Correct large gaps, but let an outstanding startup or seek finish first. YouTube
    // needs a wider tolerance because each correction can rebuffer on a phone.
    const video = videoRef.current;
    const streaming = streamingRef.current;
    const targetKey = `${target.position}:${target.updatedAt}`;
    const newStreamTarget = streaming && appliedStreamTarget.current !== targetKey;
    // A host seek must still work while buffering. Ordinary clock corrections must wait
    // until the destination is buffered, or they repeatedly discard the bytes arriving.
    const bufferedTarget =
      !!video &&
      Array.from({ length: video.buffered.length }, (_, i) => i).some(
        (i) =>
          video.buffered.start(i) <= targetTime &&
          video.buffered.end(i) >= Math.min(duration, targetTime + 2 * target.rate),
      );
    const streamSettled =
      !streaming ||
      newStreamTarget ||
      (!!video && !video.seeking && video.readyState >= 3 && bufferedTarget);
    const settled = !engine.syncing?.() && Date.now() - lastSeek.current > seekCooldown && streamSettled;
    if (
      // An ended clip needs a seek even if it's shorter than the drift tolerance.
      (target.playing && target.position === 0 && targetTime < duration / 2 &&
        (engine.ended() || (streaming && engine.time() >= duration - 0.15))) ||
      ((newStreamTarget || settled) &&
      Math.abs(drift) >
        (target.playing
          ? (streaming ? (newStreamTarget ? 1 : 3) : nativePlayback ? 0.35 : 1.25)
          : 0.1))
    ) {
      lastSeek.current = Date.now();
      engine.seek(targetTime);
      drift = 0;
    }
    if (streaming) appliedStreamTarget.current = targetKey;
    // Speed up or slow down slightly in proportion to the gap (closing it over about 3 seconds,
    // at most 8%), ignoring gaps under 25 ms. Browsers keep the pitch, so it isn't noticeable.
    // Corrections move in 1% steps, so phones aren't retuning the speed several times a second.
    const correction =
      engine.nudges && target.playing && (!streaming || streamSettled) && Math.abs(drift) > 0.025
        ? Math.round(Math.max(-0.08, Math.min(0.08, drift / (nativePlayback ? 1.5 : 3))) * 100) / 100
        : 0;
    const rate = target.rate * (1 + correction);
    if (Math.abs(engine.rate() - rate) > 0.004) engine.setRate(rate);
    if (target.playing && engine.paused() && !engine.ended() && playAttempt.current !== engine) {
      playAttempt.current = engine;
      engine
        .play()
        .catch(() => {
          // A browser that won't start sound without a tap (someone who has just joined, say)
          // still starts a silent video: join in silently, and ask for a tap for the sound.
          if (
            silencedRef.current ||
            engineRef.current !== engine ||
            !state.current.playing ||
            document.visibilityState !== 'visible'
          )
            throw new Error('Playback was blocked.');
          setSilenced(true);
          engine.setVolume(volumeRef.current.volume, true);
          return engine.play();
        })
        .then(() => {
          if (engineRef.current === engine) setBlocked(false);
        })
        .catch(() => {
          // In the background it just keeps trying; asking for a tap waits until they're back.
          if (
            engineRef.current === engine &&
            state.current.playing &&
            document.visibilityState === 'visible'
          )
            setBlocked(true);
        })
        .finally(() => {
          if (playAttempt.current === engine) playAttempt.current = null;
        });
    } else if (!target.playing && !engine.paused()) engine.pause();
  }, []);
  // Phones pause a video the moment the page goes to the background (another app, a locked
  // screen), though a song carries on. Start it again right away, so its sound carries on too:
  // waiting for the next sync tick can be too late, as a silent page in the background is put
  // to sleep.
  const hiddenResumes = useRef(0);
  const resumeHidden = useCallback(() => {
    const engine = engineRef.current;
    if (document.visibilityState === 'visible') {
      hiddenResumes.current = 0;
      return;
    }
    // A few times at most, in case the browser insists; the sync loop carries on after that.
    if (!engine || !state.current.playing || !engine.paused() || engine.ended()) return;
    if (hiddenResumes.current++ >= 5) return;
    engine.play().catch(() => {});
  }, []);
  useEffect(() => {
    const el = videoRef.current;
    document.addEventListener('visibilitychange', resumeHidden);
    el?.addEventListener('pause', resumeHidden);
    return () => {
      document.removeEventListener('visibilitychange', resumeHidden);
      el?.removeEventListener('pause', resumeHidden);
    };
  }, [resumeHidden]);
  const reconcilePlayback = useCallback((
    incoming: Playback,
    mediaId: string | null,
    roomCode: string,
  ) => {
    const context = playbackContext.current;

    if (
      !playbackMounted.current ||
      context.roomCode !== roomCode ||
      context.mediaId !== mediaId
    ) return;

    const previous = confirmedPlayback.current;

    const changed =
      previous.roomCode !== roomCode ||
      previous.mediaId !== mediaId;

    if (!changed && incoming.updatedAt < previous.playback.updatedAt)
      return;

    confirmedPlayback.current = {
      roomCode,
      mediaId,
      playback: incoming,
    };

    if (changed) pendingPlayback.current.clear();

    if (pendingPlayback.current.size > 0) return;

    state.current = incoming;
    setPlayback(incoming);
    apply();
  }, [apply]);

  useEffect(() => {
    reconcilePlayback(room.playback, room.currentId, room.code);
  }, [
    room.playback,
    room.currentId,
    room.code,
    reconcilePlayback,
  ]);
  useEffect(() => {
    const receive = (data: { playback: Playback; currentId: string }) => {
      if (data.currentId !== mediaIdRef.current) return;
      reconcilePlayback(
        data.playback,
        data.currentId,
        playbackContext.current.roomCode,
      );
    };
    const ping = async () => {
      if (!socket.connected || !playbackMounted.current) return;

      const connectionId = socket.id;
      const start = Date.now();
      const clock = await request<{ serverTime: number }>('clock:ping');

      if (
        !playbackMounted.current ||
        !socket.connected ||
        socket.id !== connectionId
      ) return;

      const rtt = Date.now() - start;
      clockSamples.current = [
        ...clockSamples.current.slice(-7),
        { rtt, offset: clock.serverTime - start - rtt / 2 },
      ];
      // The quickest recent round trip gives the most accurate reading of the server clock.
      offset.current = clockSamples.current.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
    };
    const sync = async () => {
      if (!connected || !socket.connected || !playbackMounted.current) return;

      const connectionId = socket.id;
      const roomCode = playbackContext.current.roomCode;
      const mediaId = playbackContext.current.mediaId;

      const valid = () =>
        playbackMounted.current &&
        socket.connected &&
        socket.id === connectionId &&
        playbackContext.current.roomCode === roomCode &&
        playbackContext.current.mediaId === mediaId;

      try {
        const [confirmed] = await Promise.all([
          request<{
            playback: Playback;
            currentId: string;
          }>('playback:sync'),
          ping().catch(() => {}),
        ]);

        if (valid() && confirmed.currentId === mediaId)
          reconcilePlayback(confirmed.playback, mediaId, roomCode);
      } catch {
        /* reconnect will restore state */
      }
    };
    // A reconnect may reach a different server, so re-measure the clock with a quick burst.
    const calibrate = async () => {
      if (!socket.connected || !playbackMounted.current) return;

      const connectionId = socket.id;
      clockSamples.current = [];

      // Recover playback immediately while calibrating the clock.
      void sync();

      for (let i = 0; i < 3; i++) {
        if (
          !playbackMounted.current ||
          !socket.connected ||
          socket.id !== connectionId
        ) return;

        await ping().catch(() => {});
      }
    };
    socket.on('playback:state', receive);
    if (connected) void calibrate();
    // Back from the background (timers were throttled, the player may have been paused): catch up.
    let resumeTimer: number | undefined;
    const shown = () => {
      window.clearTimeout(resumeTimer);
      if (document.visibilityState !== 'visible') return;
      shownAt.current = Date.now();
      const engine = engineRef.current;
      if (engine?.resumeAfterVisibilityChange && state.current.playing && !blockedRef.current) {
        lastSeek.current = 0;
        engine.resumeAfterVisibilityChange();
        resumeTimer = window.setTimeout(() => {
          if (engineRef.current === engine && state.current.playing && !blockedRef.current &&
              document.visibilityState === 'visible') engine.resumeAfterVisibilityChange?.();
        }, 700);
      }
      apply();
      void sync();
    };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) shown(); };
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', shown);
    const timer = setInterval(sync, 4000);
    const driftTimer = setInterval(() => {
      const el = videoRef.current;
      const target = state.current;
      // A ranged file can stall on its last frame without dispatching ended.
      // Only the room's playback leader can publish the next loop.
      if (el && el.currentSrc && target.playing && !el.seeking &&
          Number.isFinite(el.duration) && el.duration > 0 &&
          el.duration - el.currentTime < 0.15 &&
          target.position + (Date.now() + offset.current - target.updatedAt) * target.rate / 1000 > el.duration + 0.5 &&
          Date.now() - restartAt.current > 1500) {
        recoverLoop.current();
      }
      apply();
    }, 150);
    return () => {
      window.clearTimeout(resumeTimer);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', shown);
      socket.off('playback:state', receive);
      clearInterval(timer);
      clearInterval(driftTimer);
    };
  }, [apply, reconcilePlayback, connected]);
  // Friends fetch a file that's open on this device from it, and this device does the same.
  useEffect(() => shareFiles(), []);
  useEffect(() => {
    streamRetries.current = 0;
    if (!media || !sharerId || localSource) return;
    const id = media.id;
    let cancelled = false,
      stop = () => {};
    watchFile(media, sharerId)
      .then((watching) => {
        if (cancelled) return watching.stop();
        stop = watching.stop;
        setStream({ id, src: watching.src });
      })
      .catch(() => {
        if (!cancelled) setStream({ id, src: null });
      });
    return () => {
      cancelled = true;
      stop();
      setStream(undefined);
    };
  }, [media?.id, media?.url, sharerId, localSource]);
  useEffect(() => {
    const el = videoRef.current;
    clearTimeout(seekTimer.current);
    setError('');
    setDuration(0);
    setCurrentTime(0);
    setBlocked(false);
    setLoading(!!media && !covered);
    setQualities([]);
    lastSeek.current = 0;
    aligned.current = false;
    appliedStreamTarget.current = '';
    playAttempt.current = null;
    engineRef.current = null;
    const host = youtubeRef.current;
    if (!el || !host || !media || covered) return;
    const controller = new AbortController();
    let hls: Hls | undefined,
      youtube: YouTubeEngine | undefined,
      poll: ReturnType<typeof setInterval> | undefined,
      disposed = false;

    // A plain <video>/<audio> source is driven directly by the sync loop.
    if (!embedded) engineRef.current = videoEngine(el);

    // One chain, so only a single source is ever set up. (Before, an XVideos link also fell
    // through to the last branch and the hidden <video> tried to load the page as a file.)
    if (plainEmbed) {
      // A plain iframe with no player API: it is shown, but never synced or driven.
      el.pause();
      el.removeAttribute('src');
      el.load();

      const iframe = document.createElement('iframe');
      iframe.src = embed!.url;
      iframe.title = 'Embedded player';
      iframe.allow = 'autoplay; fullscreen; picture-in-picture';
      iframe.allowFullscreen = true;
      iframe.loading = 'eager';
      iframe.setAttribute('scrolling', 'no');
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.className = 'plain-embed';
      // Its own controls still work, but it can't open new tabs or send the page elsewhere
      // (no allow-popups, no allow-top-navigation), so tapping the video won't leave inflix.
      iframe.setAttribute(
        'sandbox',
        'allow-scripts allow-same-origin allow-presentation allow-forms',
      );

      host.replaceChildren(iframe);
      setLoading(false);
    } else if (embedded) {
      const events = {
        ready: (engine: YouTubeEngine) => {
          if (disposed) return;
          engineRef.current = engine;
          engine.setVolume(volumeRef.current.volume, volumeRef.current.muted);
          engine.setQuality?.(qualityRef.current);
          engine.setDisplayMode?.(displayModeRef.current);
          setLoading(false);
          apply();
        },
        state: (value: number, automatic: boolean) => {
          if (disposed) return;
          if (value === YT_STATE.BUFFERING) setLoading(true);
          else setLoading(false);
          // Started by a tap on YouTube itself after being blocked: they're joining the room
          // where it is now, not moving everyone to where this device had got to.
          const joining = value === YT_STATE.PLAYING && blockedRef.current;
          if (value === YT_STATE.PLAYING) setBlocked(false);
          if (value === YT_STATE.ENDED) endedRef.current();
          if (value === YT_STATE.PAUSED) resumeHidden();
          if (joining) {
            lastSeek.current = 0;
            apply();
          } else if (!automatic && (value === YT_STATE.PLAYING || value === YT_STATE.PAUSED))
            youtubeActionRef.current(value);
        },
        blocked: () => {
          if (disposed) return;
          setLoading(false);
          // The first time, it's tried again without sound before anyone is asked to tap.
          if (document.visibilityState === 'visible' && silencedRef.current) setBlocked(true);
        },
        error: (code: number | string) => {
          if (disposed) return;
          setLoading(false);
          setError(typeof code === 'number' ? youtubeError(code) : code);
        },
      };
      (videoId
        ? createYouTubeEngine(host, videoId, events, controller.signal)
        : syncedEmbed
          ? createEmbedEngine(host, syncedEmbed, events, controller.signal)
          : Promise.reject(new Error('Unsupported embedded player.'))
      )
        .then((engine) => {
          if (disposed) engine.destroy();
          else youtube = engine;
        })
        .catch((error: unknown) => {
          if (!disposed) {
            setLoading(false);
            setError(
              error instanceof Error
                ? error.message
                : 'The player couldn’t load. Check your connection or turn off any blocker for this site, then try again.',
            );
          }
        });
      poll = setInterval(() => {
        const engine = engineRef.current;
        if (!engine) return;
        setCurrentTime(engine.time());
        setDuration(engine.duration());
        // YouTube only knows the qualities once the video has started loading.
        const levels = engine.qualities?.() ?? [];
        setQualities((known) => (known.join() === levels.join() ? known : levels));
      }, 250);
    } else if (
      /\.m3u8(?:\?|$)/i.test(media.url) &&
      !el.canPlayType('application/vnd.apple.mpegurl')
    ) {
      import('hls.js')
        .then(({ default: HlsPlayer }) => {
          if (disposed) return;
          if (!HlsPlayer.isSupported()) {
            setLoading(false);
            setError(
              'This browser does not support this live stream. Try another browser or a direct video file.',
            );
            return;
          }
          hls = new HlsPlayer();
          hls.loadSource(media.url);
          hls.attachMedia(el);
          hls.on(HlsPlayer.Events.ERROR, (_event, data) => {
            if (data.fatal) {
              setLoading(false);
              setError(
                'This live stream couldn’t load. Check that the link allows playback on other websites.',
              );
            }
          });
        })
        .catch(() => {
          if (!disposed) {
            setLoading(false);
            setError('The live-stream player could not load. Please refresh and try again.');
          }
        });
    } else if (!local || localSource || streamSrc) {
      el.src = localSource || streamSrc || media.url;
      el.load();
    } else setLoading(!!sharerId && streamSrc === undefined);
    return () => {
      clearTimeout(seekTimer.current);
      clearTimeout(retryTimer.current);
      clearInterval(poll);
      disposed = true;
      controller.abort();
      engineRef.current = null;
      hls?.destroy();
      youtube?.destroy();
      if (plainEmbed) host.replaceChildren();
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
  }, [media?.url, media?.id, localSource, streamSrc, attempt, covered]);
  useEffect(() => {
    engineRef.current?.setVolume(volume, muted || silenced);
  }, [volume, muted, silenced, media?.id]);
  // Lock-screen and notification controls. They also help the browser keep the movie or song
  // playing while the page is in the background. Skipped for a plain iframe: it
  // can't obey them, so they would only send commands to the room that nothing follows.
  const updateRef = useRef(update);
  updateRef.current = update;
  const hereRef = useRef(here);
  hereRef.current = here;
  useEffect(() => {
    if (!('mediaSession' in navigator) || !media || plainEmbed) return;
    const session = navigator.mediaSession;
    session.metadata = new MediaMetadata({
      title: media.title,
      artist: room.name,
      album: 'inflix',
      artwork: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
    });
    const control = (playing: boolean) =>
      canControl ? () => void updateRef.current({ playing, position: hereRef.current() }) : null;
    // Pressing play there is a tap, which is what a phone wants before it lets a video it
    // paused in the background carry on: so start this device's player in it, too.
    const play = () => {
      if (state.current.playing) void engineRef.current?.play().catch(() => {});
      else control(true)?.();
    };
    const actions: [MediaSessionAction, MediaSessionActionHandler | null][] = [
      ['play', play],
      ['pause', control(false)],
    ];
    for (const [action, handler] of actions)
      try {
        session.setActionHandler(action, handler);
      } catch {
        /* not supported in this browser */
      }
    return () => {
      session.metadata = null;
      for (const [action] of actions)
        try {
          session.setActionHandler(action, null);
        } catch {
          /* not supported in this browser */
        }
    };
  }, [media?.id, media?.title, room.name, canControl, plainEmbed]);
  useEffect(() => {
    if ('mediaSession' in navigator)
      navigator.mediaSession.playbackState =
        media && !plainEmbed ? (playback.playing ? 'playing' : 'paused') : 'none';
  }, [playback.playing, media, plainEmbed]);
  async function update(patch: Partial<Playback>) {
    if (!canControl || !room.currentId) return;

    const roomCode = room.code;
    const mediaId = room.currentId;
    const connectionId = socket.id;
    const mutation = Symbol('playback');
    pendingPlayback.current.add(mutation);

    const operation = playbackQueue.current.then(async () => {
      const context = playbackContext.current;

      if (
        !playbackMounted.current ||
        context.roomCode !== roomCode ||
        context.mediaId !== mediaId ||
        !context.canControl ||
        !socket.connected ||
        socket.id !== connectionId
      ) return;

      try {
        const confirmed = await request<{
          playback: Playback;
          currentId: string;
        }>('playback:update', { mediaId, ...patch });

        if (
          playbackMounted.current &&
          socket.connected &&
          socket.id === connectionId &&
          confirmed.playback &&
          confirmed.currentId === mediaId
        ) {
          reconcilePlayback(
            confirmed.playback,
            mediaId,
            roomCode,
          );
        }
      } catch (e) {
        const latest = playbackContext.current;

        if (
          playbackMounted.current &&
          latest.roomCode === roomCode &&
          latest.mediaId === mediaId &&
          socket.id === connectionId
        ) {
          notify((e as Error).message);

          // A failed acknowledgment does not prove the mutation failed.
          // Read the authoritative state instead of repeating the command.
          try {
            const recovered = await request<{
              playback: Playback;
              currentId: string;
            }>('playback:sync');

            const context = playbackContext.current;

            if (
              playbackMounted.current &&
              socket.connected &&
              socket.id === connectionId &&
              context.roomCode === roomCode &&
              context.mediaId === mediaId &&
              recovered.currentId === mediaId &&
              recovered.playback
            ) {
              reconcilePlayback(
                recovered.playback,
                mediaId,
                roomCode,
              );
            }
          } catch {
            // Keep the last confirmed state.
            // Periodic synchronization will attempt recovery again.
          }
        }
      }
    });

    const settled = operation.finally(() => {
      if (!pendingPlayback.current.delete(mutation)) return;
      if (!playbackMounted.current) return;
      if (pendingPlayback.current.size > 0) return;

      const confirmed = confirmedPlayback.current;

      if (
        confirmed.roomCode === roomCode &&
        confirmed.mediaId === mediaId
      ) {
        reconcilePlayback(
          confirmed.playback,
          mediaId,
          roomCode,
        );
      }
    });

    playbackQueue.current = settled.catch(() => {});
    await settled;
  }
  function seek(value: number) {
    if (!canControl) return;
    aligned.current = true;
    state.current = { ...state.current, position: value, updatedAt: Date.now() + offset.current };
    lastSeek.current = Date.now();
    engineRef.current?.seek(value);
    setCurrentTime(value);
    clearTimeout(seekTimer.current);
    const roomCode = room.code;
    const mediaId = room.currentId;
    const connectionId = socket.id;

    seekTimer.current = setTimeout(() => {
      const context = playbackContext.current;

      if (
        !playbackMounted.current ||
        !socket.connected ||
        socket.id !== connectionId ||
        context.roomCode !== roomCode ||
        context.mediaId !== mediaId ||
        !context.canControl
      ) return;

      void update({ position: value });
    }, 100);
  }
  // Jumps back or ahead a few seconds, for everyone.
  function skip(seconds: number) {
    const engine = engineRef.current;
    if (!engine) return;
    const range = engine.seekable();
    const shared = state.current;
    const from =
      here() ??
      shared.position +
        (shared.playing
          ? (Math.max(0, Date.now() + offset.current - shared.updatedAt) / 1000) * shared.rate
          : 0);
    let target = Math.max(0, from + seconds);
    if (Number.isFinite(duration) && duration > 0) target = Math.min(target, duration);
    else if (range) target = Math.max(range[0], Math.min(target, range[1]));
    seek(target);
  }
  async function toggle() {
    if (!media) return;
    if (blocked) {
      setBlocked(false);
      // Catch up and start playback directly from this user gesture.
      lastSeek.current = 0;
      apply();
      return;
    }
    if (!canControl || !room.currentId || !socket.connected) return;

    const previous = state.current;
    const now = Date.now() + offset.current;
    const playing = !previous.playing;
    const position = here();

    const expected =
      previous.position +
      (previous.playing
        ? (Math.max(0, now - previous.updatedAt) / 1000) * previous.rate
        : 0);

    state.current = {
      ...previous,
      playing,
      position: position ?? expected,
      updatedAt: now,
    };

    setPlayback(state.current);
    apply();

    await update({ playing, position });
  }
  async function next() {
    const index = room.playlist.findIndex((m) => m.id === room.currentId);
    const item = room.playlist[index + 1];
    if (item) {
      try {
        await request('media:select', { id: item.id });
        await request('playback:update', { mediaId: item.id, playing: true, position: 0 });
      } catch (e) {
        notify((e as Error).message);
      }
    } else await update({ playing: false, position: here() });
  }
  // Hide controls after 10 seconds without pointer activity.
  const wakeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const wake = useCallback(() => {
    if (aiOpen) return;

    const native =
      !!containerRef.current &&
      (document.fullscreenElement ?? document.webkitFullscreenElement) === containerRef.current;

    setNativeFullscreen(native);
    setControlsHidden(false);
    setAiButtonVisible(true);

    clearTimeout(wakeTimer.current);
    wakeTimer.current = setTimeout(() => setControlsHidden(true), 10000);

    clearTimeout(aiWakeTimer.current);
    if (playback.playing) {
      aiWakeTimer.current = setTimeout(() => setAiButtonVisible(false), 15000);
    }
  }, [aiOpen, playback.playing]);

  useEffect(() => {
    document.addEventListener('fullscreenchange', wake);
    document.addEventListener('webkitfullscreenchange', wake);

    return () => {
      document.removeEventListener('fullscreenchange', wake);
      document.removeEventListener('webkitfullscreenchange', wake);
      clearTimeout(wakeTimer.current);
      clearTimeout(aiWakeTimer.current);
    };
  }, [wake]);
  useEffect(() => {
    wake();
    if (!pinned) return;
    // Keep the page behind from scrolling, and let Escape leave as it does real fullscreen.
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && setPinned(false);
    document.addEventListener('keydown', escape);
    return () => {
      document.documentElement.style.overflow = overflow;
      document.removeEventListener('keydown', escape);
    };
  }, [pinned, wake]);
  async function fullscreen() {
    const el = containerRef.current;
    if (!el) return;
    if (pinned) return setPinned(false);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.webkitFullscreenElement) await document.webkitExitFullscreen?.();
      else if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
        // Some phones accept the request without going fullscreen.
        setTimeout(() => {
          if (!document.fullscreenElement && !document.webkitFullscreenElement) setPinned(true);
        }, 500);
      } else setPinned(true);
    } catch {
      setPinned(true);
    }
  }
  useEffect(() => {
    if (!playback.playing) {
      clearTimeout(aiWakeTimer.current);
      setAiButtonVisible(true);
    } else if (!aiOpen) {
      clearTimeout(aiWakeTimer.current);
      aiWakeTimer.current = setTimeout(() => setAiButtonVisible(false), 15000);
    }
    return () => clearTimeout(aiWakeTimer.current);
  }, [playback.playing, aiOpen]);


  const screenshotInput = useRef<HTMLInputElement>(null);
  const needsScreenshot = embedded && !navigator.mediaDevices?.getDisplayMedia;
  async function captureFrame() {
    let captureStream: MediaStream | null = null;

    try {
      let blob: Blob;
      let timestamp = 0;

      if (embedded) {
        // YouTube and other embedded players cannot be read directly.
        // Capture the visible INFLIX browser tab with user permission.
        if (needsScreenshot) {
          screenshotInput.current?.click();
          return;
        }

        captureStream = await navigator.mediaDevices.getDisplayMedia({
          video: { displaySurface: 'browser' },
          audio: false,
          preferCurrentTab: true,
        } as DisplayMediaStreamOptions);

        const track = captureStream.getVideoTracks()[0];
        if (!track || track.readyState !== 'live') {
          throw new Error('No active screen capture was selected.');
        }
        const surface = track.getSettings().displaySurface;
        if (surface && surface !== 'browser') {
          notify('Choose the INFLIX browser tab to capture the video.');
          return;
        }

        const captureVideo = document.createElement('video');
        captureVideo.muted = true;
        captureVideo.playsInline = true;
        captureVideo.srcObject = captureStream;

        await captureVideo.play();

        if (!captureVideo.videoWidth || !captureVideo.videoHeight) {
          throw new Error('The captured browser tab is not ready.');
        }

        // Crop the captured tab to the actual player area.
        const player = youtubeRef.current;
        if (!player) throw new Error('The player is unavailable.');

        const rect = player.getBoundingClientRect();
        const scaleX = captureVideo.videoWidth / window.innerWidth;
        const scaleY = captureVideo.videoHeight / window.innerHeight;

        const x = Math.max(0, rect.left * scaleX);
        const y = Math.max(0, rect.top * scaleY);
        const width = Math.min(
          rect.width * scaleX,
          captureVideo.videoWidth - x,
        );
        const height = Math.min(
          rect.height * scaleY,
          captureVideo.videoHeight - y,
        );

        if (width <= 0 || height <= 0) {
          throw new Error('Could not locate the video in the captured tab.');
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width);
        canvas.height = Math.round(height);

        const context = canvas.getContext('2d');
        if (!context) throw new Error('Screenshot capture is unavailable.');

        context.drawImage(
          captureVideo,
          x, y, width, height,
          0, 0, canvas.width, canvas.height,
        );

        blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (result) =>
              result
                ? resolve(result)
                : reject(new Error('Could not create screenshot.')),
            'image/png',
          );
        });

        timestamp = engineRef.current?.time() ?? 0;
      } else {
        // Preserve the existing direct capture for regular video files.
        const video = videoRef.current;

        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
          notify('The video frame is not ready to capture yet.');
          return;
        }

        timestamp = video.currentTime;

        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        const context = canvas.getContext('2d');
        if (!context) throw new Error('Screenshot capture is unavailable.');

        context.drawImage(video, 0, 0, canvas.width, canvas.height);

        blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (result) =>
              result
                ? resolve(result)
                : reject(new Error('Could not create screenshot.')),
            'image/png',
          );
        });
      }

      const file = new File(
        [blob],
        `inflix-scene-${Math.round(timestamp)}s.png`,
        { type: 'image/png' },
      );

      setAiImage(file);
      openAI();
    } catch (error) {
      console.error('INFLIX screenshot capture failed:', error);

      const message =
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Screen capture was cancelled. Please allow tab sharing and try again.'
          : error instanceof Error
            ? error.message
            : 'Screenshot capture failed.';

      notify(message);
    } finally {
      captureStream?.getTracks().forEach((track) => track.stop());
    }
  }


  useRoomBack('player', aiOpen || isFullscreen, () => {
    if (aiOpen) closeAI();
    else void fullscreen();
  });
  const closeAI = () => {
    setAiOpen(false);
    setAiImage(null);
    wake();
  };

  const audio = media?.kind === 'audio' && !embedded;
  const screenClick = () => {
    if (canControl || blocked) void toggle();
  };
  return (
    <div
      className={`player-shell ${controlsHidden || aiOpen ? 'controls-hidden' : ''} ${aiOpen ? 'ai-open' : ''} ${isFullscreen ? 'is-fullscreen' : ''} ${pinned ? 'is-pinned' : ''} ${!media ? 'is-empty' : ''}`}
      ref={containerRef}
      inert={worldOpen}
    >
      {/* YouTube's frame swallows mouse moves, so this edge brings the controls back. */}
      {controlsHidden && <div className="controls-wake" onPointerEnter={wake} />}
      <ReactionLayer fullscreen={isFullscreen} />
      {isFullscreen && overlay}
      {needsScreenshot && (
        <input
          ref={screenshotInput}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp"
          aria-label="Choose a saved screenshot"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
              notify('Choose a JPEG, PNG or WebP screenshot up to 8 MB.');
              return;
            }
            setAiImage(file);
            openAI();
          }}
        />
      )}
      <div
        className={`player-screen ${audio ? 'audio-screen' : ''}`}
        onPointerMove={wake}
        onPointerDown={wake}
        onKeyDown={wake}
      >
        {!aiOpen && (
          <div className="inflix-ai-player-actions">
            {aiButtonVisible && (
              <button
                ref={aiTriggerRef}
                className="inflix-ai-player-icon inflix-ai-trigger"
                onClick={openAI}
                aria-label="Open IZO"
                title="IZO"
              >
                <span className="inflix-ai-trigger-glyph" aria-hidden="true">
                  <Sparkles size={20} strokeWidth={2.1} />
                  <span className="inflix-ai-trigger-accent" />
                </span>
              </button>
            )}
            {!!media && !audio && !covered && !plainEmbed && !controlsHidden && (
              <button
                className="inflix-ai-player-icon inflix-ai-camera"
                onClick={() => void captureFrame()}
                aria-label={needsScreenshot ? 'Attach a saved screenshot' : 'Capture current video frame'}
                title={needsScreenshot ? 'Attach a saved screenshot' : embedded ? 'Capture from this tab' : 'Capture frame'}
              >
                <Camera size={18} />
              </button>
            )}
          </div>
        )}
        <div className="youtube-host" ref={youtubeRef} hidden={!embedded} />
        {/* Keeps taps off YouTube's own player, so it behaves like the <video> below. While
            playback is blocked it steps aside: some phones only start after a tap on YouTube.
            Never over a plain iframe, whose own controls must stay clickable. */}
        {embedded && !blocked && !plainEmbed && (
          <div className="youtube-shield" onClick={screenClick} />
        )}
        <video
          ref={videoRef}
          hidden={embedded}
          preload="auto"
          playsInline
          style={{
            objectFit: displayMode === 'fill' ? 'cover' : 'contain',
            width: '100%',
            height: '100%',
            maxWidth: '100%',
            maxHeight: '100%',
          }}
          onLoadedMetadata={(e) => {
            setDuration(e.currentTarget.duration);
            apply();
          }}
          onCanPlay={() => {
            setLoading(false);
            apply();
          }}
          onWaiting={() => setLoading(true)}
          onPlaying={() => setLoading(false)}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onDurationChange={(e) => setDuration(e.currentTarget.duration)}
          onEnded={() => endedRef.current()}
          onError={() => {
            if (embedded || !media || !videoRef.current?.getAttribute('src')) return;
            // A stream from a friend's device can be cut short (their connection, the browser
            // tidying up): start it again before giving up.
            if (streamSrc && streamRetries.current < 2) {
              streamRetries.current++;
              retryTimer.current = setTimeout(() => setAttempt((n) => n + 1), 1500);
            } else {
              setLoading(false);
              setError(
                local
                  ? 'Your browser can’t play this file. MP4, WebM, MP3, and M4A work almost everywhere.'
                  : 'This media couldn’t load. Use a direct, publicly accessible video or audio link supported by your browser.',
              );
            }
          }}
          onClick={screenClick}
        />
        {!media && (
          <div className="player-empty">
            <h2>So, what are we watching tonight?</h2>

            <p>
              {canAdd
                ? 'Choose a file or paste a link to start watching together.'
                : 'The video will start here when your host picks something.'}
            </p>

            {canAdd && (
              <button className="button primary" onClick={onAdd}>
                Dive IN
                <Upload size={17} aria-hidden="true" />
              </button>
            )}

            <span className="empty-formats">
              MOVIES <i /> VIDEOS <i /> SONGS <i /> LIVESTREAMS
            </span>
          </div>
        )}
        {audio && (
          <div className="audio-art">
            <div className={`vinyl ${playback.playing ? 'is-playing' : ''}`}>
              <div>
                <Music2 size={35} />
              </div>
            </div>
            <h2>{media.title}</h2>
            <span>Good taste is better shared.</span>
          </div>
        )}
        {!!media && !playback.playing && !error && !loading && !needsFile && !plainEmbed && !covered && (
          <button
            className={videoId ? 'center-play center-play-youtube' : 'center-play'}
            onClick={toggle}
            disabled={!canControl && !blocked}
            aria-label={
              blocked
                ? 'Enable playback on this device'
                : canControl
                  ? 'Play for everyone'
                  : 'Waiting for host to play'
            }
          >
            <Play size={29} fill="currentColor" />
          </button>
        )}
        {/* YouTube draws its own buffering indicator inside the iframe. */}
        {loading && !videoId && !error && media && !needsFile && (
          <div className="player-buffer">
            <LoaderCircle className="spin" size={28} />
            <span>
              {streamSrc && sharer
                ? `Streaming from ${sharer.name}’s device…`
                : 'Getting your moment ready…'}
            </span>
          </div>
        )}
        {error && !needsFile && (
          <div className="player-error">
            <Film size={28} />
            <h3>We couldn’t play that one.</h3>
            <p>{error}</p>
            {canAdd && (
              <button className="button secondary" onClick={onAdd}>
                Try another link
              </button>
            )}
          </div>
        )}
        {local && filePrompt && needsFile && (
          <div className="player-error">
            <Film size={28} />
            <h3>{filePrompt.title}</h3>
            <p>{filePrompt.text}</p>
            <label className="button secondary">
              Choose the file
              <input
                type="file"
                accept="video/*,audio/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file || !media) return;
                  if (file.size !== local.size)
                    notify('That file is a different size from the room’s, so it may not line up.');
                  chooseLocal(media.url, file);
                }}
              />
            </label>
          </div>
        )}
        {covered && media && (
          <div className="player-error">
            <Film size={28} />
            <h3>Adult content</h3>
            <p>
              This one is for adults only and can’t be kept in sync. Show it on this screen only if
              you’re 18 or older.
            </p>
            <button className="button secondary" onClick={() => { setRevealed(media.id); onReveal(media.id); }}>
              Show it
            </button>
          </div>
        )}
        {blocked && !error && !needsFile && media && (
          <button className="autoplay-prompt" onClick={toggle}>
            <Play size={16} />
            Tap to join playback on this device
          </button>
        )}
        {silenced && !blocked && !error && !needsFile && media && playback.playing && (
          <button className="autoplay-prompt" onClick={() => setSilenced(false)}>
            <Volume2 size={16} />
            Tap for sound
          </button>
        )}

        {plainEmbed ? (
          <div className="player-controls plain-controls">
            <div className="control-row">
              <span style={{ flex: 1 }} />
              <button
                className="icon-button"
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                onClick={fullscreen}
              >
                {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            </div>
          </div>
        ) : (
          <div className="player-controls">
            <div className="control-row">
              <button
                className="icon-button"
                aria-label={playback.playing ? 'Pause for everyone' : 'Play for everyone'}
                onClick={toggle}
                disabled={!media || (!canControl && !blocked)}
              >
                {playback.playing ? (
                  <Pause size={19} fill="currentColor" />
                ) : (
                  <Play size={19} fill="currentColor" />
                )}
              </button>
              <button
                className="icon-button jump-control"
                aria-label="Back 5 seconds"
                onClick={() => skip(-5)}
                disabled={!media || !canControl || !Number.isFinite(duration)}
              >
                <RotateCcw size={17} />
                <span>5</span>
              </button>
              <button
                className="icon-button jump-control"
                aria-label="Forward 5 seconds"
                onClick={() => skip(5)}
                disabled={!media || !canControl || !Number.isFinite(duration)}
              >
                <RotateCw size={17} />
                <span>5</span>
              </button>
              <button
                className="icon-button skip-control"
                aria-label="Next in queue"
                onClick={next}
                disabled={
                  !canControl ||
                  room.playlist.findIndex((m) => m.id === room.currentId) >=
                    room.playlist.length - 1
                }
              >
                <SkipForward size={17} />
              </button>
              <button
                className="icon-button"
                aria-label={muted ? 'Unmute media' : 'Mute media'}
                onClick={() => setMuted(!muted)}
              >
                {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                className="volume-slider"
                aria-label="Media volume"
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={muted ? 0 : volume}
                onChange={(e) => {
                  setVolume(Number(e.target.value));
                  setMuted(false);
                }}
                style={{ '--progress': `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
              />
              {/* Time and timeline travel together: on phones they become the top row. */}
              <div className="seek-group">
              <span className="player-time">
                {time(currentTime)}
                <span> / {duration === Infinity ? 'LIVE' : time(duration)}</span>
              </span>
              <input
                className="seek-bar"
                aria-label="Seek for everyone"
                type="range"
                min="0"
                max={Number.isFinite(duration) && duration > 0 ? duration : 1}
                step="0.1"
                value={Math.min(
                  currentTime,
                  Number.isFinite(duration) && duration > 0 ? duration : 1,
                )}
                disabled={!media || !canControl || !Number.isFinite(duration)}
                onChange={(e) => seek(Number(e.target.value))}
                style={
                  {
                    '--progress': `${duration > 0 && Number.isFinite(duration) ? (currentTime / duration) * 100 : 0}%`,
                  } as React.CSSProperties
                }
              />
              </div>
              <select
                className="speed-select"
                aria-label="Playback speed for everyone"
                value={playback.rate}
                onChange={(e) => update({ rate: Number(e.target.value) })}
                disabled={!canControl || !media}
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}×
                  </option>
                ))}
              </select>
              {qualities.length > 0 && (
                <select
                  className="speed-select quality-select"
                  aria-label="Video quality on this device"
                  value={qualities.includes(quality) ? quality : 'auto'}
                  onChange={(e) => {
                    setQuality(e.target.value);
                    engineRef.current?.setQuality?.(e.target.value);
                  }}
                >
                  <option value="auto">Auto</option>
                  {qualities.map((level) => (
                    <option key={level} value={level}>
                      {QUALITY_LABELS[level] || level}
                    </option>
                  ))}
                </select>
              )}
              {(!embedded || !!videoId) && (
                <select
                  className="speed-select display-select"
                  aria-label="Video display mode on this device"
                  value={displayMode}
                  onChange={(e) => {
                    const mode = e.target.value as DisplayMode;
                    setDisplayMode(mode);
                    engineRef.current?.setDisplayMode?.(mode);
                  }}
                >
                  <option value="fill">Fill</option>
                  <option value="fit">Fit</option>
                  <option value="original">Original</option>
                </select>
              )}
              <button
                className="icon-button"
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                onClick={fullscreen}
              >
                {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            </div>
          </div>
        )}
        <InflixAI
          open={aiOpen && !worldOpen}
          covered={worldOpen}
          onClose={closeAI}
          initialImage={aiImage}
          origin={aiOrigin}
          roomCode={room.code}
          identity={identity}
        />
      </div>
    </div>
  );
}
