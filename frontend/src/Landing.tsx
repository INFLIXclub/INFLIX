import './LandingParallax.css';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Lock,
  Maximize2,
  Pause,
  Play,
  Plus,
  Send,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Brand, Modal } from './components';
import InstallPill from './InstallPill';

const categories = [
  {
    name: 'Movie nights',
    title: 'Make any night a movie night.',
    text: 'The opening scene. The plot twist. The shared silence. Be there for all of it, together.',
    image: 'cinema',
    tag: 'Pass the popcorn',
    alt: 'A warmly lit cinema, ready for movie night',
  },
  {
    name: 'Music sessions',
    title: 'Your favorite songs. Your favorite people.',
    text: 'Trade discoveries, build a queue, and let the soundtrack to your friendship play on.',
    image: 'music',
    tag: 'On the same wavelength',
    alt: 'Colorful lights above a concert crowd',
  },
  {
    name: 'Just hanging out',
    title: 'No plans is a pretty good plan.',
    text: 'Put something on. Catch up. Let a quick hello turn into one of those nights.',
    image: 'adventure',
    tag: 'Good company, anywhere',
    alt: 'An open green landscape under a soft evening sky',
  },
] as const;

const steps = [
  {
    title: 'Open your room.',
    text: 'Choose a name and your private screening room is ready before the popcorn is. It’s your space, from the very first click.',
  },
  {
    title: 'Send the invitation.',
    text: 'Share one link or a six-letter code. Your people step in from wherever they are, no account required.',
    note: 'One link. All your favorite people.',
  },
  {
    title: 'Press play. Feel closer.',
    text: 'Watch in sync, turn your cameras on, and let the good times do their thing.',
    note: 'You’re right here, together.',
  },
];

const faqs = [
  [
    'Do we need to create an account?',
    'Nope. Just choose a display name, create a room, and share the link. Your friends can join with a name and your invitation. That’s it.',
  ],
  [
    'What can we watch or listen to?',
    'Add a direct link to a video or audio file, or an HLS live stream. MP4, WebM, MP3, and other formats supported by your browser work. YouTube links work too, as long as the owner allows the video to play on other websites. You can also share a video or song from your device (up to 100 MB); it’s deleted when the room closes. Or play a file straight from your device without uploading it: everyone chooses their own copy, and it stays in sync. Subscription streaming services aren’t supported.',
  ],
  [
    'How does watching together work?',
    'The room shares a playback clock. Play, pause, seek, and speed changes are sent to everyone, and the player checks for drift regularly. A friend joining midway catches up to the current moment. Network conditions can still cause small delays.',
  ],
  [
    'Is my room private?',
    'Rooms have no public listing. Only people with your code or invitation link can find yours. The host can lock the room, remove someone, and decide who can control playback.',
  ],
  [
    'Can I use it on my phone?',
    'Absolutely. The room adapts to your phone, with separate tabs for chat, people, and the queue. Voice and camera access need a secure connection and your browser’s permission. Rooms support up to eight people.',
  ],
];

const people = [
  { name: 'You', initial: 'Yo' },
  { name: 'Lelouch', initial: 'Le' },
  { name: 'Yuuihci', initial: 'Yu' },
  { name: 'Light', initial: 'Li' },
];

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Scroll choreography, kept deliberately small:
 * - elements marked [data-reveal] get data-in="true" once, when they enter the viewport;
 * - elements marked [data-progress] get a --vp custom property (0 to 1) while on screen,
 *   which the stylesheet turns into parallax, scale, the manifesto and the sync bars.
 *   The value is eased toward where the scroll position says it should be, rather than
 *   set straight to it, so the motion glides instead of snapping with the wheel;
 * - the .l-progress hairline at the top gets --page, how far down the page you are.
 * With reduced motion everything is shown immediately and nothing follows the scroll.
 */
function useLandingMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const reveals = Array.from(el.querySelectorAll<HTMLElement>('[data-reveal]'));
    let io: IntersectionObserver | undefined;
    if (reduce || !('IntersectionObserver' in window)) {
      for (const node of reveals) node.dataset.in = 'true';
    } else {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            (entry.target as HTMLElement).dataset.in = 'true';
            io?.unobserve(entry.target);
          }
        },
        { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
      );
      for (const node of reveals) io.observe(node);
    }
    if (reduce) return () => io?.disconnect();

    const tracked = Array.from(el.querySelectorAll<HTMLElement>('[data-progress]'));
    const bar = el.querySelector<HTMLElement>('.l-progress');
    const eased = new Map<HTMLElement, { target: number; value: number; on: boolean }>();
    for (const node of tracked) eased.set(node, { target: 0, value: 0, on: false });
    // How much of the remaining distance is covered each frame.
    const EASE = 0.13;
    let frame = 0;
    let first = true;
    const tick = () => {
      frame = 0;
      const vh = window.innerHeight;
      // Read every position first, then write, so the browser lays out only once.
      for (const node of tracked) {
        const s = eased.get(node)!;
        const rect = node.getBoundingClientRect();
        s.on = !(rect.bottom < -vh * 0.25 || rect.top > vh * 1.25);
        s.target =
          node.dataset.progress === 'exit'
            ? clamp(-rect.top / rect.height)
            : clamp((vh - rect.top) / (vh + rect.height));
        // The first pass, and anything off screen, simply sits at its place.
        if (first || !s.on) s.value = s.target;
      }
      let moving = false;
      for (const node of tracked) {
        const s = eased.get(node)!;
        if (!s.on && !first) continue;
        const gap = s.target - s.value;
        if (Math.abs(gap) > 0.0005) {
          s.value += gap * EASE;
          moving = true;
        } else s.value = s.target;
        node.style.setProperty('--vp', s.value.toFixed(4));
      }
      first = false;
      if (bar) {
        const max = document.documentElement.scrollHeight - vh;
        bar.style.setProperty('--page', (max > 0 ? clamp(window.scrollY / max) : 0).toFixed(4));
      }
      if (moving) frame = requestAnimationFrame(tick);
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    tick();
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    return () => {
      io?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', queue);
      window.removeEventListener('resize', queue);
    };
  }, [root]);
}

/**
 * Pointer depth, desktop only: sets --mx (-1 to 1, the pointer's place across the window)
 * on the elements marked [data-depth], eased so the layers settle softly. Nothing happens
 * on touch screens or with reduced motion.
 */
function usePointerDepth(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (reduce || !fine) return;
    const targets = Array.from(el.querySelectorAll<HTMLElement>('[data-depth]'));
    let goal = 0;
    let now = 0;
    let frame = 0;
    const tick = () => {
      frame = 0;
      now += (goal - now) * 0.07;
      const settled = Math.abs(goal - now) < 0.001;
      if (settled) now = goal;
      for (const node of targets) node.style.setProperty('--mx', now.toFixed(4));
      if (!settled) frame = requestAnimationFrame(tick);
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const move = (event: PointerEvent) => {
      goal = (event.clientX / window.innerWidth - 0.5) * 2;
      queue();
    };
    const leave = () => {
      goal = 0;
      queue();
    };
    window.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [root]);
}

/** Words that rise out of a mask, one after another (the hero headline). */
function Words({ text, from = 0, tail }: { text: string; from?: number; tail?: ReactNode }) {
  const words = text.split(' ');
  return (
    <>
      {words.map((word, i) => (
        <Fragment key={i}>
          <span className="l-w">
            <span className="l-wi" style={{ '--i': from + i } as CSSProperties}>
              {word}
              {i === words.length - 1 ? tail : null}
            </span>
          </span>
          {i < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </>
  );
}

/** Words that light up one by one as the section scrolls through (the manifesto). */
function Lit({ text }: { text: string }) {
  const words = text.split(' ');
  return (
    <>
      {words.map((word, i) => (
        <Fragment key={i}>
          <span className="l-lit" style={{ '--i': i, '--n': words.length } as CSSProperties}>
            {word}
          </span>
          {i < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </>
  );
}

function Actions({ onCreate, onJoin }: { onCreate: () => void; onJoin: () => void }) {
  return (
    <>
      <button className="button primary l-btn" onClick={onCreate}>
        Create a room <ArrowUpRight size={18} />
      </button>
      <button className="button secondary l-btn" onClick={onJoin}>
        Join a room
      </button>
    </>
  );
}

const delay = (n: number) => ({ '--d': n }) as CSSProperties;

export default function Landing({
  onCreate,
  onJoin,
}: {
  onCreate: () => void;
  onJoin: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const video = useRef<HTMLVideoElement>(null);
  const [tab, setTab] = useState(0);
  const [faq, setFaq] = useState<number | null>(null);
  const [demo, setDemo] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [demoError, setDemoError] = useState(false);
  const selected = categories[tab];
  const [installVisible, setInstallVisible] = useState(false);
  useEffect(() => {
    const section = root.current?.querySelector('.l-manifesto');
    if (!section) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInstallVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15 },
    );

    observer.observe(section);
    return () => observer.disconnect();
  }, []);
  useLandingMotion(root);
  usePointerDepth(root);

  // Progressive navbar scroll animation
  useEffect(() => {
    const nav = root.current?.querySelector<HTMLElement>('.l-capsule');
    if (!nav) return;

    const update = () => {
      const y = window.scrollY;
      const h = window.innerHeight;

      nav.classList.toggle('is-pill', y > h * 0.5);
      nav.classList.toggle('is-join', y > h * 1.5);
      nav.classList.toggle('is-create', y > h * 2.5);
    };

    window.addEventListener('scroll', update, { passive: true });
    update();

    return () => window.removeEventListener('scroll', update);
  }, []);

  function toggleDemo() {
    const el = video.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => setDemoError(true));
    else el.pause();
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = categories.length - 1;
    let next = index;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="landing" ref={root}>
      {/* A hairline that fills as you read down the page. */}
      <div className="l-progress" aria-hidden="true">
        <i />
      </div>

      {/* The only navigation: a floating glass capsule with the two actions. */}
      <header className="l-capsule">
        <Brand onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} />
        <button className="button secondary" onClick={onJoin}>
          Join a room
        </button>
        <button className="button primary" onClick={onCreate}>
          Create a room <ArrowUpRight size={16} />
        </button>
      </header>

      <main>
        {/* 1. Hero: a projector in the dark */}
        <section className="l-hero" data-progress="exit" data-depth>
          <div className="l-hero-bg" aria-hidden="true">
            <img src="/images/cinema.jpg" alt="" />
          </div>
          <div className="l-hero-in">
            <span className="l-pill l-glass">
             A private theater for you and your people.
            </span>
            <h1 className="l-h1" aria-label="Different places. Same moment.">
              <span className="l-line" aria-hidden="true">
                <Words text="Different places." />
              </span>
              <span className="l-line" aria-hidden="true">
                <Words text="Same moment." from={2} tail={<span className="l-dot"></span>} />
              </span>
            </h1>
            <p className="l-sub">
              Watch together. Listen together. Be together, in perfect sync, from anywhere in the
              world.
            </p>
            <div className="l-actions">
              <Actions onCreate={onCreate} onJoin={onJoin} />
            </div>
          </div>
          <div className="l-hero-chip l-glass" aria-hidden="true">
           No tickets. No distance. Just INFLIX.
          </div>
        </section>

        {/* 2. The room, in layers */}
        <section className="l-showcase" data-progress aria-label="A look inside a room">
          <div className="l-head" data-reveal>
            <span className="l-kick">The room</span>
            <h2 className="l-h2">Your own private screening room.</h2>
            <p className="l-lede">
              One picture, one clock, one conversation. Everything you need to watch together, and
              nothing you don’t.
            </p>
          </div>
          <div className="l-rig" data-depth>
            <div className="l-rig-main">
              <button
                className="l-screen"
                onClick={() => setDemo(true)}
                aria-label="Play a preview of Sintel"
              >
                <span className="l-frame">
                  <video
                    src="/videos/fightclubclip.mp4"
                    autoPlay
                    muted
                    loop
                    playsInline
                    preload="metadata"
                  />
                </span>
                <span className="l-shade" />
                <span className="l-top-bar">
                  <span>
                    <strong>Friday, with the favorites</strong>
                    <small>
                      <Lock size={11} /> Private room
                    </small>
                  </span>
                  <span className="l-code-chip">KR7 M2Q</span>
                </span>
                <span className="l-play l-glass">
                  <Play size={24} fill="currentColor" />
                </span>
                <span className="l-cap">
                  <strong>A little escape</strong>
                  <small>A big world. Better together.</small>
                </span>
                <span className="l-controls">
                  <Play size={15} fill="currentColor" />
                  <span className="l-bar">
                    <i />
                    <b />
                  </span>
                  <span className="l-time">
                    02:34 <span>/ 14:48</span>
                  </span>
                  <Volume2 size={15} />
                  <Maximize2 size={15} />
                </span>
              </button>
            </div>
            <aside className="l-rig-chat l-glass" aria-hidden="true">
              <div className="l-rig-tabs">
                <b>Chat</b>
                <span>Video</span>
                <span>Queue</span>
              </div>
              <div className="l-rig-msgs">
                <p>
                  <em>Lelouch</em>
                  Are you serious right now bruuh? 💀
                </p>
                <p>
                  <em>Yuuihci</em>
                  Freaking INFLIX is crazy
                </p>
                <p className="own">
                  <em>You</em>
                  Alright man I gotchu
                </p>
              </div>
              <div className="l-rig-compose">
                <span>you got live chat here...</span>
                <i>
                  <Send size={13} />
                </i>
              </div>
            </aside>
            <div className="l-rig-people" aria-hidden="true">
              {people.map((person, i) => (
                <span className={`l-tile ${i === 0 ? 'l-you' : ''}`} key={person.name}>
                  {person.initial}
                  <small>{person.name}</small>
                </span>
              ))}
            </div>
            <div className="l-rig-toast l-glass" aria-hidden="true">
              <span className="live-dot" /> Light joined the call
            </div>
          </div>
        </section>

        {/* 3. A single line, lit word by word */}
        <section className="l-manifesto content-width" data-progress>
          <p className="l-statement">
            <Lit text="Distance shouldn’t get the best seat." />
          </p>
        </section>

        {/* 4. How it works: large numerals, alternating sides */}
        <section className="l-steps content-width" id="how-it-works">
          <div className="l-head" data-reveal>
            <span className="l-kick">Less setup. More together.</span>
            <h2 className="l-h2">Three steps. A whole lot closer.</h2>
            <p className="l-lede">
              No downloads. No “what’s your password?” Just send the link and settle in.
            </p>
          </div>
          {steps.map((step, i) => (
            <article
              className="l-s"
              key={step.title}
              data-side={i % 2 ? 'r' : 'l'}
              data-progress
            >
              <span className="l-s-n" aria-hidden="true">
                0{i + 1}
              </span>
              <div className="l-s-t" data-reveal>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
                {i === 0 ? (
                  <button className="button secondary small" onClick={onCreate}>
                    Create your room <ArrowRight size={15} />
                  </button>
                ) : (
                  <span className="l-note">{step.note}</span>
                )}
              </div>
            </article>
          ))}
        </section>

        {/* 5. In sync: two screens, one clock */}
        <section className="l-sync content-width" data-progress>
          <div className="l-sync-copy" data-reveal>
            <span className="l-kick">Perfectly in the moment</span>
            <h2 className="l-h2">One heartbeat. Every screen.</h2>
            <p className="l-lede">
              Play, pause and seek land for everyone at once, so the laugh, the gasp and the silence
              arrive together.
            </p>
          </div>
          <div className="l-sync-art" aria-hidden="true">
            <div className="l-dev l-laptop">
              <div className="l-dev-screen">
                <img src="/images/adventure.jpg" alt="" loading="lazy" />
                <span className="l-dev-bar">
                  <i />
                </span>
                <span className="l-dev-time">12:48</span>
              </div>
            </div>
            <div className="l-dev l-phone">
              <div className="l-dev-screen">
                <img src="/images/adventure.jpg" alt="" loading="lazy" />
                <span className="l-dev-bar">
                  <i />
                </span>
                <span className="l-dev-time">12:48</span>
              </div>
            </div>
            <span className="l-sync-pill l-glass">
              <span className="live-dot" /> In sync
            </span>
          </div>
        </section>

        {/* 6. Moments: a large selector beside one image */}
        <section className="l-moments content-width" id="made-for-you">
          <div className="l-head" data-reveal>
            <span className="l-kick">It’s not just what you watch</span>
            <h2 className="l-h2">It’s who you share it with.</h2>
          </div>
          <div className="l-mgrid">
            <div className="l-sel" role="tablist" aria-label="Ways to spend time together">
              {categories.map((c, i) => (
                <button
                  key={c.name}
                  className="l-sel-tab"
                  id={`moment-tab-${i}`}
                  role="tab"
                  aria-selected={tab === i}
                  aria-controls="moment-panel"
                  tabIndex={tab === i ? 0 : -1}
                  ref={(node) => {
                    tabRefs.current[i] = node;
                  }}
                  onClick={() => setTab(i)}
                  onKeyDown={(event) => onTabKey(event, i)}
                >
                  <span className="l-sel-n" aria-hidden="true">
                    0{i + 1}
                  </span>
                  {c.name}
                </button>
              ))}
            </div>
            <div className="l-view" data-progress>
              {categories.map((c, i) => (
                <div className="l-view-img" data-on={tab === i} key={c.image}>
                  <img src={`/images/${c.image}.jpg`} alt={tab === i ? c.alt : ''} loading="lazy" />
                </div>
              ))}
              <div
                className="l-view-copy l-glass"
                id="moment-panel"
                role="tabpanel"
                aria-labelledby={`moment-tab-${tab}`}
                key={tab}
              >
                <span className="l-kick">{selected.tag}</span>
                <h3>{selected.title}</h3>
                <p>{selected.text}</p>
                <button className="button primary small" onClick={onCreate}>
                  Get everyone together <ArrowUpRight size={15} />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 7. Together: chat, laughter and reactions over the music image */}
        <section className="l-together" data-progress>
          <div className="l-together-bg" aria-hidden="true">
            <img src="/images/anime.jpg" alt="" loading="lazy" />
          </div>
          <div className="l-together-in content-width">
            <div className="l-together-copy" data-reveal>
              <span className="l-kick">Chat, laugh, react</span>
              <h2 className="l-h2">Grab Your Anime. Get Hooked.</h2>
              <p className="l-lede">
                Live chat, quick reactions and voice or video whenever you want them, right over the
                picture.
              </p>
            </div>
            <div className="l-talk" aria-hidden="true">
              <p className="l-bub l-glass" data-reveal style={delay(0)}>
                <em>Lelouch</em>Okay, everyone ready?
              </p>
              <p className="l-bub l-glass r" data-reveal style={delay(2)}>
                <em>Light</em>Three. Two. One. Play.
              </p>
              <p className="l-bub l-glass" data-reveal style={delay(4)}>
                <em>Yuuihci</em>That ending. I need a minute.
              </p>
              <span className="l-chip l-glass c1" data-reveal style={delay(5)}>
                🍿
              </span>
              <span className="l-chip l-glass c2" data-reveal style={delay(6)}>
                🔥
              </span>
              <span className="l-chip l-glass c3" data-reveal style={delay(7)}>
                ❤️
              </span>
              <span className="l-voice l-glass" data-reveal style={delay(8)}>
                <span className="live-dot" /> 3 in the call
              </span>
            </div>
          </div>
        </section>

{/* 8. Private: the host's controls */}
<section className="l-private content-width" data-progress>
  <div className="l-private-copy" data-reveal>
    <span className="l-kick">Your room. Your rules.</span>
    <h2 className="l-h2">Private by design. Yours to command.</h2>
    <p className="l-lede">
      Rooms have no public listing. Lock the door, choose who holds the remote, and decide
      who stays.
    </p>
    <p className="l-triplet">
      No sign-up.
      <br />
      No listing.
      <br />
      No strangers.
    </p>
  </div>

  <div className="l-host l-glass" data-reveal style={delay(1)}>
    <div className="l-host-top">
      <span>
        <small>Room code</small>
        <strong>KR7 M2Q</strong>
      </span>
      <span className="l-pill l-glass">
        <Lock size={13} /> Locked
      </span>
    </div>

    <div className="l-host-row">
      <span>
        <b>Everyone gets the remote</b>
        <small>Let friends play, pause and choose media.</small>
      </span>
      <button
        type="button"
        className="l-sw"
        aria-label="Toggle everyone gets the remote"
        onClick={(e) => e.currentTarget.classList.toggle("on")}
      >
        <span />
      </button>
    </div>

    <div className="l-host-row">
      <span>
        <b>Lock the room</b>
        <small>Keep new guests out. Friends keep their seat.</small>
      </span>
      <button
        type="button"
        className="l-sw on"
        aria-label="Toggle lock the room"
        onClick={(e) => e.currentTarget.classList.toggle("on")}
      >
        <span />
      </button>
    </div>

    <div className="l-host-row">
      <span>
        <b>Queue access</b>
        <small>Let someone add to tonight’s lineup.</small>
      </span>
      <button
        type="button"
        className="l-sw on"
        aria-label="Toggle queue access"
        onClick={(e) => e.currentTarget.classList.toggle("on")}
      >
        <span />
      </button>
    </div>
  </div>
</section>

        {/* 9. Questions */}
        <section className="l-faq content-width" id="questions">
          <div className="l-head" data-reveal>
            <span className="l-kick">A few things, before play</span>
            <h2 className="l-h2">Glad you asked.</h2>
          </div>
          <div className="l-faq-list">
            {faqs.map(([question, answer], i) => (
              <div className="l-q" data-open={faq === i} key={question}>
                <button
                  onClick={() => setFaq(faq === i ? null : i)}
                  aria-expanded={faq === i}
                  aria-controls={`faq-${i}`}
                >
                  {question}
                  <Plus size={22} />
                </button>
                <div className="l-a" id={`faq-${i}`}>
                  <div>
                    <p>{answer}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 10. The ending: one image, one message, one signature */}
        <section className="l-finale" data-progress>
          <div className="l-finale-bg" aria-hidden="true">
            <img src="/images/music.jpg" alt="" loading="lazy" />
          </div>
          <div className="l-finale-in">
            <span className="l-pill l-glass" data-reveal>
              Tonight, together
            </span>
            <h2 className="l-finale-h">
              <span data-reveal style={delay(0)}>
                Your people.
              </span>{' '}
              <span data-reveal style={delay(1)}>
                One room.
              </span>{' '}
              <span data-reveal style={delay(2)}>
                Tonight.
              </span>
            </h2>
            <p className="l-finale-p" data-reveal style={delay(3)}>
              Open a room in seconds. No sign-up. No fuss. Just press play.
            </p>
            <div className="l-actions" data-reveal style={delay(4)}>
              <Actions onCreate={onCreate} onJoin={onJoin} />
            </div>
          </div>
          <div className="l-sign" aria-hidden="true">
            INFLIX
          </div>
        </section>
      </main>

      {demo && (
        <Modal
          title="A peek at movie night."
          subtitle="Try Sintel, an open movie by the Blender Foundation."
          onClose={() => {
            setDemo(false);
            setPlaying(false);
            setDemoError(false);
          }}
          className="demo-modal"
          showSymbol={false}
        >
          <video
            ref={video}
            src="/videos/fightclubclip.mp4"
            muted={muted}
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setDemoError(true)}
            poster="/images/fightclubposter.jpg"
          />

          <div className="demo-actions">
            <button className="button secondary" onClick={toggleDemo}>
              {playing ? <Pause size={17} /> : <Play size={17} />}
              {playing ? 'Pause' : 'Play preview'}
            </button>

            <button
              className="icon-button"
              onClick={() => setMuted(!muted)}
              aria-label={muted ? 'Unmute preview' : 'Mute preview'}
            >
              {muted ? <VolumeX size={19} /> : <Volume2 size={19} />}
            </button>

            <button
              className="button primary"
              onClick={() => {
                setDemo(false);
                onCreate();
              }}
            >
              Watch with friends <ArrowRight size={16} />
            </button>
          </div>

          {demoError && (
            <p className="form-error">
              This preview couldn’t load. You can still create a room and add your own media link.
            </p>
          )}
        </Modal>
      )}

      {installVisible && <InstallPill placement="floating" dismissible animated />}
    </div>
  );
}