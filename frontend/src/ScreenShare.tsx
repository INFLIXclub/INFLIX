import ReactionLayer from './ReactionBurst';
import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, RotateCw, Volume2, VolumeX } from 'lucide-react';
import { generateUUID, request, socket } from './lib';
import type { Person, Room } from './types';

type Capture = { id: string; stream: MediaStream };
type Signal = {
  from: string;
  screenId: string;
  link: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
};

function release(capture: Capture | null) {
  capture?.stream.getTracks().forEach((track) => track.stop());
}

export function useScreenShare(room: Room, me: string, notify: (message: string) => void) {
  const owner = room.participants.find((p) => p.screenId && p.online);
  const self = room.participants.find((p) => p.id === me);
  const host = room.hostId === me;
  const permission = self?.screenPermission;
  const [busy, setBusy] = useState(false);
  const capture = useRef<Capture | null>(null);
  const generation = useRef(0);
  const id = owner?.screenId;
  const canStop = host || owner?.id === me;

  useEffect(() => {
    const reset = () => {
      generation.current++;
      release(capture.current);
      capture.current = null;
    };
    socket.on('disconnect', reset);
    const leave = () => {
      if (capture.current) socket.emit('screen:set', { id: capture.current.id, active: false });
      reset();
    };
    window.addEventListener('pagehide', leave);
    return () => {
      socket.off('disconnect', reset);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [room.code]);

  useEffect(() => {
    if (capture.current && capture.current.id !== id) {
      release(capture.current);
      capture.current = null;
    }
  }, [id]);

  async function toggle() {
    if (busy) return;
    const mobile =
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
      window.matchMedia('(pointer: coarse) and (max-width: 768px)').matches;
    if (mobile && !(id && canStop)) {
      return notify('Screen sharing is available on desktop only. Please use a desktop to share.');
    }
    const version = generation.current;
    setBusy(true);
    try {
      if (id) {
        if (!canStop) return notify(owner.name + ' is sharing their screen.');
        release(capture.current);
        await request('screen:set', { active: false, id });
        return;
      }
      if (permission === 'pending' && !host) {
        await request('screen:permission', { action: 'cancel' });
        return;
      }
      if (!navigator.mediaDevices?.getDisplayMedia) {
        return notify(
          'This browser can watch shares. To present, use a supported browser on HTTPS or localhost.',
        );
      }
      if (!host && permission !== 'approved') {
        await request('screen:permission', { action: 'request' });
        notify('Screen sharing request sent to the host.');
        return;
      }
      // Keep the picker on a direct click, including after the host grants access.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'browser',
          frameRate: { ideal: 24, max: 30 },
          width: { ideal: 1920 },
        },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        windowAudio: 'window',
        selfBrowserSurface: 'exclude',
      } as DisplayMediaStreamOptions);
      const next = { id: generateUUID(), stream };
      const track = stream.getVideoTracks()[0];
      if (version !== generation.current || !track || track.readyState === 'ended') {
        release(next);
        return;
      }
      capture.current = next;
      const end = () => {
        release(next);
        if (capture.current === next) {
          void request('screen:set', { active: false, id: next.id }).catch(() => {});
        }
      };
      track.addEventListener('ended', end, { once: true });
      try {
        await request('screen:set', { active: true, id: next.id });
        if (!stream.getAudioTracks().length)
          notify(
            'Sharing without sound. To include audio, stop sharing and select a browser tab with “Share tab audio” on.',
          );
      } catch (error) {
        end();
        capture.current = null;
        throw error;
      }
    } catch (error) {
      if (version !== generation.current) return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        notify('Screen sharing was cancelled or permission was denied.');
      } else {
        notify(
          error instanceof DOMException
            ? 'Could not capture this screen. Try a different window or tab.'
            : (error as Error).message,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const label = owner
    ? canStop
      ? 'Stop screen sharing'
      : owner.name + ' is sharing'
    : host || permission === 'approved'
      ? 'Share screen'
      : permission === 'pending'
        ? 'Cancel screen sharing request'
        : 'Request screen sharing';
  return { owner, canStop, toggle, label, busy, permission, stream: capture.current?.stream };
}

// A dedicated one-way connection per viewer keeps screen tracks out of the call.
function connectScreen(
  owner: string,
  screenId: string,
  local: MediaStream | undefined,
  show: (stream: MediaStream | null) => void,
  fail: () => void,
) {
  const peers = new Map<
    string,
    { pc: RTCPeerConnection; link: string; pending: RTCIceCandidateInit[] }
  >();
  let closed = false;
  let link = generateUUID();
  let timeout: number;
  let announce: number;
  const config = fetch('/api/ice')
    .then((r) => r.json() as Promise<RTCConfiguration>)
    .catch(() => ({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    }));
  const send = (to: string, key: string, data: Partial<Signal>) =>
    request('screen:signal', {
      to,
      screenId,
      link: key,
      role: local ? 'source' : 'viewer',
      ...data,
    });
  const retry = () => {
    if (closed || local) return;
    peers.get(owner)?.pc.close();
    peers.delete(owner);
    show(null);
    link = generateUUID();
    // Room state may arrive at a viewer before the presenter mounts the stage.
    const ready = () => void send(owner, link, {}).catch(() => {});
    ready();
    window.clearInterval(announce);
    announce = window.setInterval(ready, 1200);
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => {
      window.clearInterval(announce);
      fail();
    }, 15000);
  };

  async function receive(signal: Signal) {
    const { from, description, candidate } = signal;
    if (signal.screenId !== screenId || (!local && (from !== owner || signal.link !== link)))
      return;
    const options = await config;
    if (closed || (!local && signal.link !== link)) return;
    let peer = peers.get(from);
    const start = local && !description && !candidate;
    if (start && peer?.link === signal.link) return;
    if (start || (!local && !peer)) {
      peer?.pc.close();
      const pc = new RTCPeerConnection(options);
      peer = { pc, link: signal.link, pending: [] };
      peers.set(from, peer);
      pc.onicecandidate = ({ candidate }) => {
        if (candidate)
          void send(from, signal.link, { candidate: candidate.toJSON() }).catch(() => {});
      };
      pc.onconnectionstatechange = () => {
        if (closed || peers.get(from)?.pc !== pc) return;
        if (pc.connectionState === 'failed') {
          pc.close();
          peers.delete(from);
          if (!local) retry();
        }
      };
      if (local) {
        local.getTracks().forEach((track) => pc.addTrack(track, local));
        await pc.setLocalDescription(await pc.createOffer());
        await send(from, signal.link, { description: pc.localDescription!.toJSON() });
        return;
      }
      const incoming = new MediaStream();
      pc.ontrack = ({ track }) => {
        if (peers.get(from)?.pc !== pc) return;
        // Audio can arrive later or in a separate WebRTC stream.
        incoming.addTrack(track);
        if (track.kind === 'video') {
          window.clearTimeout(timeout);
        }
        if (incoming.getVideoTracks().length) show(new MediaStream(incoming.getTracks()));
      };
    }
    if (!peer || peer.link !== signal.link) return;
    const { pc, pending } = peer;
    if (candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(candidate);
      else pending.push(candidate);
    }
    if (description) {
      window.clearInterval(announce);
      await pc.setRemoteDescription(description);
      for (const item of pending.splice(0)) await pc.addIceCandidate(item);
      if (!local) {
        await pc.setLocalDescription(await pc.createAnswer());
        await send(from, signal.link, { description: pc.localDescription!.toJSON() });
      }
    }
  }
  const listener = (data: Signal) => {
    void receive(data).catch(() => {
      if (!closed && !local && data.link === link) fail();
    });
  };
  socket.on('screen:signal', listener);
  if (!local) retry();
  return {
    prune(people: Person[]) {
      for (const [id, peer] of peers) {
        if (!people.some((p) => p.id === id && p.online)) {
          peer.pc.close();
          peers.delete(id);
        }
      }
    },
    close() {
      closed = true;
      window.clearInterval(announce);
      socket.off('screen:signal', listener);
      window.clearTimeout(timeout);
      peers.forEach((peer) => peer.pc.close());
      peers.clear();
    },
  };
}

// Look for the existing Stop sharing pill in the capture. Its red top and
// bottom surround a line of light text, with dark padding on either side.
function includesPresenter(ctx: CanvasRenderingContext2D, video: HTMLVideoElement) {
  const { width, height } = ctx.canvas;
  ctx.drawImage(video, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const red = (i: number) =>
    pixels[i] > 170 && pixels[i + 1] < 95 && pixels[i + 2] > 30 && pixels[i + 2] < 130;
  for (let y = 1; y < height - 5; y++) {
    for (let x = 1; x < width; x++) {
      const start = x;
      while (x < width && red((y * width + x) * 4)) x++;
      const length = x - start;
      if (length < 15 || length > 180) continue;
      const center = start + Math.floor(length / 2);
      if (red(((y - 1) * width + center) * 4)) continue;
      const limit = Math.min(height, y + Math.ceil(length * 0.65));
      let text = false;
      for (let row = y + 1; row < limit; row++) {
        let light = 0,
          fill = 0;
        for (let col = start; col < x; col++) {
          const i = (row * width + col) * 4;
          if (red(i)) fill++;
          else if (pixels[i] > 190 && pixels[i + 1] > 100 && pixels[i + 2] > 105) light++;
        }
        if (text && fill > length * 0.92) return true;
        if (light > length * 0.15 && fill > length * 0.18) text = true;
      }
    }
  }
  return false;
}

export function ScreenStage({
  owner,
  local,
  people,
  stop,
}: {
  owner: Person;
  local?: MediaStream;
  people: Person[];
  stop?: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [rotated, setRotated] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const update = () => {
      setExpanded(document.fullscreenElement === stage.current);
      setRotated(false);
    };
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  const video = useRef<HTMLVideoElement>(null);
  const connection = useRef<ReturnType<typeof connectScreen> | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [hidePreview, setHidePreview] = useState(true);
  const [toolsHidden, setToolsHidden] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  function showTools() {
    setToolsHidden(false);
    window.clearTimeout(hideTimer.current);
    if (!local && rendered)
      hideTimer.current = window.setTimeout(() => setToolsHidden(true), 10000);
  }
  const [failed, setFailed] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    showTools();
    return () => window.clearTimeout(hideTimer.current);
  }, [local, rendered, expanded]);

  useEffect(() => {
    if (!local) return;
    const el = video.current!;
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 450;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    let clearFrames = 0;
    const check = () => {
      if (el.readyState < 2 || document.hidden) return;
      // A pointer or a modal backdrop obscures the stop pill. Keep the last
      // decision through the interaction and wait for fresh, unobscured frames.
      if (
        stage.current?.querySelector('.screen-tools:hover') ||
        document.querySelector('.modal-backdrop, [role="dialog"]')
      ) {
        clearFrames = 0;
        return;
      }
      if (includesPresenter(ctx, el)) clearFrames = 0;
      else clearFrames++;
      setHidePreview(clearFrames < 4);
    };
    const timer = window.setInterval(check, 350);
    return () => window.clearInterval(timer);
  }, [local]);
  const [attempt, setAttempt] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const [muted, setMuted] = useState(false);
  const [needsAudio, setNeedsAudio] = useState(false);
  const sound = stream?.getAudioTracks()[0];
  useEffect(() => {
    const el = audio.current;
    if (!el || !sound || local) return;
    const feed = new MediaStream([sound]);
    el.srcObject = feed;
    const play = () => {
      if (el.srcObject !== feed || el.muted) return;
      void el
        .play()
        .then(() => {
          if (el.srcObject === feed) setNeedsAudio(false);
        })
        .catch(() => {
          if (el.srcObject === feed) setNeedsAudio(true);
        });
    };
    const retry = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.screen-tools button')) return;
      if (el.paused) play();
    };
    play();
    sound.addEventListener('unmute', retry);
    document.addEventListener('visibilitychange', retry);
    document.addEventListener('pointerup', retry);
    return () => {
      document.removeEventListener('pointerup', retry);
      document.removeEventListener('visibilitychange', retry);
      sound.removeEventListener('unmute', retry);
      el.srcObject = null;
    };
  }, [sound, local]);
  function toggleAudio() {
    const el = audio.current;
    if (!el) return;
    const silence = !muted && !needsAudio;
    setMuted(silence);
    el.muted = silence;
    if (!silence)
      void el
        .play()
        .then(() => setNeedsAudio(false))
        .catch(() => setNeedsAudio(true));
  }
  useEffect(() => {
    setFailed(false);
    const session = connectScreen(
      owner.id,
      owner.screenId!,
      local,
      (value) => {
        setFailed(false);
        setStream(value);
      },
      () => setFailed(true),
    );
    connection.current = session;
    return () => session.close();
  }, [owner.id, owner.screenId, local, attempt]);
  useEffect(() => connection.current?.prune(people), [people]);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    setRendered(false);
    setBlocked(false);
    const source = local ?? stream;
    if (!source) return;
    let active = true;
    let timer = window.setTimeout(() => setFailed(true), 12000);
    const track = source.getVideoTracks()[0];
    const stalled = () => {
      window.clearTimeout(timer);
      setRendered(false);
      timer = window.setTimeout(() => setFailed(true), 12000);
    };
    track?.addEventListener('mute', stalled);
    const ready = () => {
      if (!active || el.paused || !el.videoWidth || track?.muted) return;
      window.clearTimeout(timer);
      setFailed(false);
      setBlocked(false);
      setRendered(true);
    };
    el.muted = true;

    el.srcObject = new MediaStream(source.getVideoTracks());
    // A remote track can arrive before a single frame has been decoded.
    let callback: number | undefined;
    const waitForFrame = () => {
      if (callback !== undefined) el.cancelVideoFrameCallback(callback);
      callback = el.requestVideoFrameCallback?.(ready);
      if (callback === undefined && el.readyState >= 2 && !el.paused) ready();
    };
    waitForFrame();
    track?.addEventListener('unmute', waitForFrame);
    el.addEventListener('playing', waitForFrame);
    el.play().catch(() => {
      if (active) setBlocked(true);
    });
    return () => {
      active = false;
      track?.removeEventListener('mute', stalled);
      track?.removeEventListener('unmute', waitForFrame);
      window.clearTimeout(timer);
      if (callback !== undefined) el.cancelVideoFrameCallback(callback);
      el.removeEventListener('playing', waitForFrame);
      el.srcObject = null;
    };
  }, [stream, local]);
  return (
    <div
      ref={stage}
      className="player-shell shared-screen"
      onPointerMove={showTools}
      onPointerDown={showTools}
      onFocus={showTools}
    >
      <ReactionLayer fullscreen={expanded} />
      <video
        className={expanded && rotated ? 'share-rotated' : undefined}
        ref={video}
        muted
        playsInline
        aria-label={owner.name + ' shared screen'}
        style={{ opacity: local && hidePreview ? 0 : 1 }}
      />
      {!local && <audio ref={audio} muted={muted} />}
      {local && hidePreview && (
        <div className="screen-presenter" role="status">
          <svg
            width="36"
            height="36"
            viewBox="0 0 36 36"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.2"
            aria-hidden="true"
          >
            <rect x="3" y="4" width="30" height="21" rx="3" />
            <path d="M18 25v6m-6 0h12" />
            <svg x="8" y="6" width="20" height="17" overflow="hidden">
              <path className="share-arrow" d="M6 8l4-4 4 4m-4-4v9" />
              <path className="share-arrow next" d="M6 8l4-4 4 4m-4-4v9" />
            </svg>
          </svg>
          <strong>You’re sharing your screen</strong>
          <span>Switch to the content you want everyone to see.</span>
        </div>
      )}
      {!local && (!rendered || failed || blocked) && (
        <div className="screen-wait" role="status">
          {blocked ? (
            <button
              onClick={() =>
                video.current
                  ?.play()
                  .then(() => setBlocked(false))
                  .catch(() => setFailed(true))
              }
            >
              Play shared screen
            </button>
          ) : failed ? (
            <button
              onClick={() => {
                setStream(null);
                setAttempt((n) => n + 1);
              }}
            >
              Reconnect to shared screen
            </button>
          ) : (
            'Connecting to shared screen…'
          )}
        </div>
      )}
      <div className="screen-tools" data-hidden={toolsHidden && !needsAudio}>
        <span>
          {local ? 'You’re sharing' : rendered ? owner.name + ' is sharing' : 'Screen share'}
        </span>
        {stop && <button onClick={stop}>Stop sharing</button>}
        {!local && sound && (
          <button
            aria-label={muted || needsAudio ? 'Enable shared audio' : 'Mute shared audio'}
            onClick={toggleAudio}
          >
            {needsAudio ? 'Tap for sound' : muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
        )}
        {!local && expanded && navigator.maxTouchPoints > 0 && (
          <button
            aria-label="Rotate shared screen"
            aria-pressed={rotated}
            onClick={() => setRotated((value) => !value)}
          >
            <RotateCw size={17} />
          </button>
        )}
        {!local && document.fullscreenEnabled && (
          <button
            aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen shared screen'}
            onClick={() =>
              void (
                expanded ? document.exitFullscreen() : stage.current?.requestFullscreen()
              )?.catch(() => {})
            }
          >
            {expanded ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        )}
      </div>
    </div>
  );
}
