// Minimal wrapper around the YouTube IFrame Player API so the shared player can
// drive a YouTube video with the same sync logic it uses for <video>.
import type { DisplayMode, Engine } from './types';

type YTPlayer = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  setVolume(volume: number): void;
  unloadModule(name: string): void;
  getAvailableQualityLevels?(): string[];
  getPlaybackQuality?(): string;
  mute(): void;
  unMute(): void;
  destroy(): void;
};
type YTNamespace = {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      width: string;
      height: string;
      playerVars: Record<string, string | number>;
      events: {
        onReady: () => void;
        onStateChange: (event: { data: number }) => void;
        onError: (event: { data: number }) => void;
        onPlaybackRateChange: (event: { data: number }) => void;
        onAutoplayBlocked: () => void;
      };
    },
  ) => YTPlayer;
};
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

// YouTube ignores requests for a quality; it picks one to suit the height of its picture in
// device pixels. So for a chosen quality the picture is drawn at the height below and scaled to
// fit the player. It won't go under 480p this way, so lower qualities aren't offered.
const QUALITY_HEIGHT: Record<string, number> = {
  hd2160: 2160,
  hd1440: 1440,
  hd1080: 1080,
  hd720: 720,
  large: 480,
};

const hosts = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;
export function youtubeId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!hosts.test(parsed.hostname)) return null;
  const id = parsed.hostname.toLowerCase().endsWith('youtu.be')
    ? parsed.pathname.split('/')[1]
    : parsed.pathname === '/watch'
      ? parsed.searchParams.get('v')
      : parsed.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/)?.[1];
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

export async function youtubeTitle(url: string, signal?: AbortSignal): Promise<string | null> {
  const response = await fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
    { signal },
  );
  if (!response.ok) return null;
  const data = (await response.json()) as { title?: unknown };
  return typeof data.title === 'string' ? data.title.slice(0, 100) : null;
}

export function youtubeError(code: number) {
  if (code === 2)
    return 'This YouTube link looks incomplete. Copy the full video link and try again.';
  if (code === 5) return 'This YouTube video can’t play in this browser. Try another browser.';
  if (code === 100) return 'This YouTube video is private, removed, or unavailable.';
  if (code === 101 || code === 150)
    return 'The owner of this YouTube video doesn’t allow it to play on other websites.';
  return 'This YouTube video couldn’t load. Try again or pick another video.';
}


let api: Promise<YTNamespace> | undefined;

function loadYouTube(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (api) return api;

  api = new Promise<YTNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="youtube.com/iframe_api"]',
    );

    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timeout);
      existingScript?.removeEventListener('error', handleError);
    };

    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      api = undefined;
      reject(new Error('YouTube could not load.'));
    };

    const succeed = () => {
      if (settled) return;

      if (!window.YT?.Player) {
        fail();
        return;
      }

      settled = true;
      cleanup();
      resolve(window.YT);
    };

    const handleReady = () => {
      try {
        previous?.();
      } catch (error) {
        console.error('Previous YouTube API callback failed:', error);
      } finally {
        succeed();
      }
    };

    function handleError() {
      fail();
    }

    const timeout = window.setTimeout(fail, 15_000);

    window.onYouTubeIframeAPIReady = handleReady;

    if (existingScript) {
      existingScript.addEventListener('error', handleError, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = handleError;
      document.head.append(script);
    }
  });

  return api;
}


export type YouTubeEngine = Engine & { destroy(): void };

export async function createYouTubeEngine(
  host: HTMLElement,
  videoId: string,
  on: {
    ready: (engine: YouTubeEngine) => void;
    state: (state: number, automatic: boolean) => void;
    blocked: () => void;
    error: (code: number) => void;
  },
  signal?: AbortSignal,
): Promise<YouTubeEngine> {
  const YT = await loadYouTube();
  if (signal?.aborted) throw new DOMException('Player was removed.', 'AbortError');
  // YouTube replaces the element it is given, so hand it a child React doesn't own.
  const mount = document.createElement('div');
  const frame = document.createElement('div');
  frame.className = 'youtube-frame';
  frame.append(mount);
  // Shows only the picture. YouTube's frame is taller than it, above and below, and that is
  // where YouTube draws its title, links, and logo whenever the video starts: out of sight.
  const clip = document.createElement('div');
  clip.className = 'youtube-clip';
  clip.append(frame);
  host.replaceChildren(clip);
  // Width over height of the picture; YouTube only tells us through its link preview.
  let aspect = 16 / 9;
  let ready = false;
  // Where a cued (not yet started) video will begin; getCurrentTime() is unreliable until then.
  let cuedAt: number | null = 0;
  let seekPending: { position: number; at: number } | null = null;
  let pausePending = false;
  let autoplayBlocked = false;
  // The room's speed. YouTube resets to 1x whenever it (re)loads the video, so it's re-applied.
  let desiredRate = 1;
  // This viewer's quality; 'auto' leaves the frame at the player's own size.
let desiredQuality = 'auto';
const displayMode = { current: 'fill' as DisplayMode };
let qualityTimer: number | undefined;

const fit = () => {
  const containerWidth = host.clientWidth;
  const containerHeight = host.clientHeight;
  if (!containerWidth || !containerHeight) return;

  let width: number;
  let height: number;

  switch (displayMode.current) {
    case 'fit':
    case 'original': {
      // YouTube: show the complete video, centered, without cropping.
      // Original uses Fit because YouTube does not expose reliable native dimensions.
      width = Math.min(containerWidth, containerHeight * aspect);
      height = width / aspect;
      break;
    }

    case 'fill':
    default: {
      width = Math.max(containerWidth, containerHeight * aspect);
      height = width / aspect;
      break;
    }
  }

  clip.style.width = `${containerWidth}px`;
  clip.style.height = `${containerHeight}px`;
  clip.style.left = '0px';
  clip.style.top = '0px';

const qualityScale = QUALITY_HEIGHT[desiredQuality]
  ? QUALITY_HEIGHT[desiredQuality] / (height * devicePixelRatio)
  : 1;

// Keep the hidden YouTube interface outside the visible picture.
const margin = Math.max(110, height * 0.2);

frame.style.width = `${width * qualityScale}px`;
frame.style.height = `${(height + 2 * margin) * qualityScale}px`;

const offsetX = (containerWidth - width) / 2;
const offsetY = (containerHeight - height) / 2 - margin;

frame.style.transform =
  `translate(${offsetX}px, ${offsetY}px) scale(${1 / qualityScale})`;
};
  const resized = new ResizeObserver(fit);
  resized.observe(host);
  fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
    { signal },
  )
    .then((response) => response.json())
    .then(({ width, height }: { width?: number; height?: number }) => {
      if (!(width! > 0 && height! > 0)) return;
      // The preview rounds to whole pixels (200 x 113 for 16:9).
      aspect = Math.abs(width! / height! - 16 / 9) < 0.02 ? 16 / 9 : width! / height!;
      fit();
    })
    .catch(() => {});
  const keepRate = () => {
    if (player.getPlaybackRate() !== desiredRate) player.setPlaybackRate(desiredRate);
  };
  let pending: { promise: Promise<void>; done: (ok: boolean) => void; timer: number } | null = null;
  const state = () => player.getPlayerState();
  const active = () => state() === YT_STATE.PLAYING || state() === YT_STATE.BUFFERING;
  const idle = () => [YT_STATE.UNSTARTED, YT_STATE.CUED, YT_STATE.ENDED].includes(state());
  const seeking = () => {
    if (seekPending && state() !== YT_STATE.BUFFERING && !idle()) {
      if (
        Math.abs(player.getCurrentTime() - seekPending.position) < 1 ||
        Date.now() - seekPending.at > 10_000
      )
        seekPending = null;
    }
    return seekPending !== null;
  };
  let hasPlayed = false;
  const player: YTPlayer = new YT.Player(mount, {
    videoId,
    width: '100%',
    height: '100%',
    playerVars: {
      // None of YouTube's own controls: Player's controls drive it, for everyone.
      controls: 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      playsinline: 1,
      rel: 0,
      origin: location.origin,
    },
    events: {
      onReady: () => {
        ready = true;
        on.ready(engine);
      },
      onStateChange: ({ data }) => {
        const automatic = !!pending || !!seekPending || (pausePending && data === YT_STATE.PAUSED);
        if (data === YT_STATE.PAUSED) pausePending = false;
        if (data === YT_STATE.PLAYING) {
          hasPlayed = true;
          cuedAt = null;
          autoplayBlocked = false;
          seeking();
          pending?.done(true);
        }
        if (data === YT_STATE.PLAYING) {
          keepRate();
          // Captions stay off for everyone. YouTube may load them again from someone's account
          // settings each time the video (re)loads, so they're removed on every start.
          player.unloadModule('captions');
          player.unloadModule('cc');
        }
        on.state(data, automatic);
      },
      onPlaybackRateChange: () => {
        if (state() === YT_STATE.PLAYING) keepRate();
      },
      onError: ({ data }) => {
        pending?.done(false);
        on.error(data);
      },
      onAutoplayBlocked: () => {
        autoplayBlocked = true;
        pending?.done(false);
        on.blocked();
      },
    },
  });
  const engine: YouTubeEngine = {
    nudges: false,
    ready: () => ready,
    syncing: () =>
      !autoplayBlocked && (!!pending || state() === YT_STATE.BUFFERING || (seeking() && !idle())),
    duration: () => {
      const duration = player.getDuration();
      return duration > 0 ? duration : NaN;
    },
    seekable: () => null,
    time: () =>
      seeking()
        ? seekPending!.position
        : cuedAt !== null && idle()
          ? cuedAt
          : player.getCurrentTime(),
    seek(seconds) {
      seekPending = { position: seconds, at: Date.now() };
      // Seeking a cued or ended video starts playback, so re-cue it at the new spot instead.
      if (idle()) {
        cuedAt = seconds;
        player.cueVideoById({ videoId, startSeconds: seconds });
      } else player.seekTo(seconds, true);
    },
    rate: () => player.getPlaybackRate(),
    setRate(rate) {
      desiredRate = rate;
      player.setPlaybackRate(rate);
    },
    // The iframe can keep reporting BUFFERING after the browser suspends
    // its video. A pending resume can itself stall. Protect the initial startup and blocked prompts.
    resumeAfterVisibilityChange() {
      if (!ready || !hasPlayed || autoplayBlocked) return;
      // A pre-suspend seek may never acknowledge its old position after waking.
      if (seekPending && Date.now() - seekPending.at > 1000) seekPending = null;
      if (state() === YT_STATE.BUFFERING || (pending && state() === YT_STATE.PAUSED))
        player.playVideo();
    },
    paused: () => autoplayBlocked || !active(),
    ended: () => state() === YT_STATE.ENDED,
    play() {
      if (pending) return pending.promise;
      if (!autoplayBlocked && state() === YT_STATE.PLAYING) return Promise.resolve();
      autoplayBlocked = false;
      pausePending = false;
      if (!pending) {
        let resolve!: () => void, reject!: (error: Error) => void;
        const promise = new Promise<void>((a, b) => {
          resolve = a;
          reject = b;
        });
        // Older embeds may omit onAutoplayBlocked. Buffering is not a playback failure, and on a
        // slow connection the video can take a while to get as far as buffering: someone joining
        // part-way through gets one more wait before it counts as blocked.
        let waits = 0;
        const check = () => {
          if (!pending) return;
          if (state() === YT_STATE.BUFFERING || (state() === YT_STATE.UNSTARTED && !waits++))
            pending.timer = window.setTimeout(check, 8000);
          else pending.done(state() === YT_STATE.PLAYING);
        };
        const timer = window.setTimeout(check, 8000);
        pending = {
          promise,
          timer,
          done(ok) {
            if (pending) clearTimeout(pending.timer);
            pending = null;
            if (ok) resolve();
            else reject(new Error('Playback was blocked.'));
          },
        };
      }
      const { promise } = pending;
      player.playVideo();
      return promise;
    },
    pause: () => {
      pausePending = true;
      pending?.done(false);
      player.pauseVideo();
    },
    setVolume(volume, muted) {
      player.setVolume(Math.round(volume * 100));
      if (muted) player.mute();
      else player.unMute();
    },
    qualities: () =>
      (player.getAvailableQualityLevels?.() ?? []).filter((level) => level in QUALITY_HEIGHT),
    setQuality(level) {
      if (level === desiredQuality) return;
      desiredQuality = level;
      fit();
      // What's already buffered is in the old quality; once YouTube has seen its new size, a
      // seek to the same spot makes it fetch the new one.
      clearTimeout(qualityTimer);
      qualityTimer = window.setTimeout(() => {
        if (state() === YT_STATE.PLAYING) engine.seek(player.getCurrentTime());
      }, 1000);
    },
    setDisplayMode(mode) {
      if (displayMode.current === mode) return;
      displayMode.current = mode;
      fit();
    },
    destroy() {
      pending?.done(false);
      clearTimeout(qualityTimer);
      resized.disconnect();
      player.destroy();
      clip.remove();
    },
  };
  return engine;
}
