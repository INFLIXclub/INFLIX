import './LandingParallax.css';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Instagram,
  Lock,
  Maximize2,
  Pause,
  Play,
  Plus,
  Send,
  UsersRound,
  Volume2,
  VolumeX,
  Link2,
  Zap,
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


const HERO_HEADLINES = [
  ['Watch together.', 'Anything. Anywhere.'],
  ['Your World.', 'Your Entertainment.'],
  ['Different Places.', 'Same Moment.'],
  ['Watch More.', 'Together, Anywhere.'],
  ['One Room.', 'Endless Moments.'],
  ['Miles Apart.', 'Play Together.'],
  ['Your People.', 'Your Moments.'],
  ['One Place.', 'All Together.'],
];


function RotatingHeroHeadline() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [phase, setPhase] = useState<'enter' | 'exit'>('enter');

  // Let every staggered letter finish its 3D flip before changing the text.
  const [firstLine, secondLine] = HERO_HEADLINES[activeIndex];
  const lastLetterDelay = Math.max(
    (firstLine.length - 1) * 42,
    (secondLine.length - 1 + 4) * 42,
  );
  const animationDuration = 800;
  const fullSequence = lastLetterDelay + animationDuration;

  useEffect(() => {
    const exitTimer = window.setTimeout(() => setPhase('exit'), 4700);
    const nextTimer = window.setTimeout(() => {
      setActiveIndex((current) => (current + 1) % HERO_HEADLINES.length);
      setPhase('enter');
    }, 4700 + fullSequence - 100);

    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(nextTimer);
    };
  }, [activeIndex, fullSequence]);

  const renderLetters = (value: string, line: number) =>
    Array.from(value).map((char, index) => {
      const stagger = (index + line * 4) * 42;
      const delay = phase === 'enter'
        ? stagger
        : Math.max(0, lastLetterDelay - stagger);

      return (
        <span
          key={`${activeIndex}-${line}-${index}`}
          className="l-hero-flip-letter"
          style={{
            animationName: phase === 'enter'
              ? 'inflix-hero-letter-flip-in'
              : 'inflix-hero-letter-flip-out',
            animationDuration: `${animationDuration}ms`,
            animationTimingFunction: phase === 'enter'
              ? 'cubic-bezier(.22,1,.36,1)'
              : 'cubic-bezier(.64,0,.78,0)',
            animationFillMode: 'both',
            animationDelay: `${delay}ms`,
          }}
        >
          {char === ' ' ? '\u00A0' : char}
        </span>
      );
    });

  return (
    <>
      <style>{`
        .l-rotating-headline {
          perspective: 900px;
          perspective-origin: 50% 50%;
        }
        .l-rotating-headline .l-hero-flip-letter {
          display: inline-block;
          transform-origin: 50% 100%;
          transform-style: preserve-3d;
          backface-visibility: hidden;
          will-change: transform, opacity, filter;
        }
        @keyframes inflix-hero-letter-flip-in {
          from {
            opacity: 0;
            transform: rotateX(-70deg) translate3d(0, 14px, 0);
            filter: blur(3px);
          }
          to {
            opacity: 1;
            transform: rotateX(0deg) translate3d(0, 0, 0);
            filter: blur(0);
          }
        }
        @keyframes inflix-hero-letter-flip-out {
          from {
            opacity: 1;
            transform: rotateX(0deg) translate3d(0, 0, 0);
            filter: blur(0);
          }
          to {
            opacity: 0;
            transform: rotateX(-70deg) translate3d(0, 14px, 0);
            filter: blur(3px);
          }
        }
      `}</style>
      <h1
        className={`l-h1 l-rotating-headline is-${phase}`}
        aria-label={`${firstLine} ${secondLine}`}
      >
        <span className="l-line" aria-hidden="true">
          {renderLetters(firstLine, 0)}
        </span>
        <span className="l-line" aria-hidden="true">
          {renderLetters(secondLine, 1)}
        </span>
      </h1>
    </>
  );
}


type LandingUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
};

export default function Landing({
  onCreate,
  onJoin,
  onSignIn,
  user,
}: {
  onCreate: () => void;
  onJoin: () => void;
  onSignIn: () => void;
  user: LandingUser | null;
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
    let observer: IntersectionObserver | undefined;

    const revealInstall = () => {
      setInstallVisible(true);
      observer?.disconnect();
      window.clearTimeout(timer);
    };

    // Reveal after 10 seconds even if the visitor does not scroll.
    const timer = window.setTimeout(revealInstall, 10000);

    const section = root.current?.querySelector('.l-manifesto');

    if (section && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) revealInstall();
        },
        { threshold: 0.15 },
      );

      observer.observe(section);
    }

    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, []);
  useLandingMotion(root);
  usePointerDepth(root);


// Show room actions only after the hero has passed the navbar.
const [scrolled, setScrolled] = useState(false);

useEffect(() => {
  const hero = root.current?.querySelector<HTMLElement>('.l-hero');
  if (!hero) return;

  const NAV_HEIGHT = 84;
  let ticking = false;

  const updateNavbar = () => {
    const heroBottom = hero.getBoundingClientRect().bottom;
    setScrolled(heroBottom <= NAV_HEIGHT);
    ticking = false;
  };

  const onScroll = () => {
    if (ticking) return;

    ticking = true;
    window.requestAnimationFrame(updateNavbar);
  };

  updateNavbar();

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);

  return () => {
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
  };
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

      {/* Main navigation */}
      <header className={`l-capsule${scrolled ? ' is-scrolled' : ''}`}>
        <button
          type="button"
          className="l-nav-brand"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          aria-label="INFLIX home"
        >
          <svg className="l-brand-symbol" viewBox="118 150 276 205" aria-hidden="true">
            <path
              d="M151 189V321M224 321V184L360 296V204"
              fill="none"
              stroke="currentColor"
              strokeWidth="58"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="l-brand-word">INFLIX</span>
        </button>

        <div className="l-nav-right">
          <button type="button" className="l-nav-join" onClick={onJoin}>
            <UsersRound size={15} strokeWidth={2} />
            <span>Join room</span>
          </button>

          <button type="button" className="l-nav-create" onClick={onCreate}>
            <span>Create a room</span>
            <ArrowUpRight size={15} strokeWidth={2.2} />
          </button>

          {user ? (
            <button
              type="button"
              className="l-nav-user"
              aria-label={`Signed in as ${user.displayName || user.email}`}
              title={user.email}
            >
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" />
              ) : (
                <span>{(user.displayName || user.email).charAt(0).toUpperCase()}</span>
              )}
            </button>
          ) : (
            <button type="button" className="l-nav-signup" onClick={onSignIn}>
              Sign up
            </button>
          )}
        </div>
      </header>


      <main>

{/* 1. Hero */}
<section
  className="l-hero"
  id="home"
  data-progress="exit"
  data-depth
>
  {/* Cinema background — only one */}
  <div className="l-hero-bg" aria-hidden="true">
    <img src="/images/cinema-desktop.webp" alt="" />
  </div>


  {/* Main hero content */}

<div className="l-hero-in">

  <span className="l-hero-eyebrow">
    THE WATCH-TOGETHER PLATFORM
  </span>

  <RotatingHeroHeadline />

  <p className="l-sub">
    <span>
      Bring your favourite movies, videos, live streams into one room.
    </span>
    {' '}
    <span>
      Watch together in perfect sync. Share a link and invite your people.
    </span>
    {' '}
    <span>
      No sign-up, no complicated setup — just press play.
    </span>
  </p>

  <div className="l-actions">
    <Actions onCreate={onCreate} onJoin={onJoin} />
  </div>

  <div className="l-hero-benefits">
    <div className="l-benefit">
      <UsersRound size={21} strokeWidth={1.8} />
      <span>No sign-up to join</span>
    </div>

    <span className="l-benefit-divider" />

    <div className="l-benefit">
      <Link2 size={21} strokeWidth={1.8} />
      <span>100+ supported sites</span>
    </div>

    <span className="l-benefit-divider" />

    <div className="l-benefit">
      <Zap size={21} strokeWidth={1.8} />
      <span>Real-time sync</span>
    </div>
  </div>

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
                aria-label="Play a preview of INFLIX"
              >
                <span className="l-frame">
<video
  src="/videos/inflixintro.mp4"
  poster="/images/inflix-poster.webp"
  autoPlay
  muted
  loop
  playsInline
  preload="auto"
  aria-label="INFLIX watch party preview"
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
                <img src="/images/adventure-desktop.webp" alt="" loading="lazy" />
                <span className="l-dev-bar">
                  <i />
                </span>
                <span className="l-dev-time">12:48</span>
              </div>
            </div>
            <div className="l-dev l-phone">
              <div className="l-dev-screen">
                <img src="/images/adventure-desktop.webp" alt="" loading="lazy" />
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
        <section
          className="l-moments content-width"
          id="features"
        >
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
                  <img src={`/images/${c.image}-desktop.webp`} alt={tab === i ? c.alt : ''} loading="lazy" />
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
            <img src="/images/anime-desktop.webp" alt="" loading="lazy" />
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

        {/* IZO — personal and shared curiosity */}
        <section className="l-new-feature l-izo content-width" data-progress>
          <div className="l-new-copy" data-reveal>
            <span className="l-kick">Meet IZO</span>
            <h2 className="l-h2">Every story sparks a little curiosity.</h2>
            <p className="l-lede">Find your next favorite movie, explore characters, unravel endings or ask anything on your mind. All without leaving INFLIX.</p>
            <div className="l-new-notes">
              <p><strong>Private AI.</strong> Just you and IZO.</p>
              <p><strong>Room AI.</strong> A conversation with everyone in your room.</p>
            </div>
          </div>
          <div className="l-new-art l-izo-art" data-reveal>
            <div className="l-izo-exchange">
              <p className="l-izo-question">What should I watch tonight?</p>
              <p className="l-izo-answer">Try Arrival. A thoughtful sci-fi story that stays with you long after the credits.</p>
            </div>
            <div className="l-izo-exchange">
              <p className="l-izo-question">Why did Cooper leave Murph?</p>
              <p className="l-izo-answer">He hoped to find a future for humanity — and for his daughter.</p>
            </div>
            <div className="l-izo-exchange">
              <p className="l-izo-question">Can you host movie trivia for us?</p>
              <p className="l-izo-answer">Absolutely. First question: which film features the line “Why so serious?”</p>
            </div>
          </div>
        </section>

        {/* INFLIX World — shared interests, new connections */}
        <section className="l-new-feature l-world content-width">
          <div className="l-new-copy">
            <span className="l-kick">INFLIX World</span>
            <h2 className="l-h2">Somewhere, someone wants to watch what you do.</h2>
            <p className="l-lede">Discover people with shared interests. Send an interest, connect when they accept, and start a private conversation. Your next movie night starts with a connection.</p>
            <div className="l-new-flow">Discover <ArrowRight size={14} /> Connect <ArrowRight size={14} /> Talk <ArrowRight size={14} /> Watch together</div>
          </div>
          <div className="l-new-art l-world-art">
            <article className="l-world-post">
              <span className="l-world-avatar" aria-hidden="true">AM</span>
              <div className="l-world-post-body">
                <div className="l-world-post-head">
                  <div><strong>Alex Morgan</strong><small><i /> Online · India</small></div>
                  <span className="l-world-time">Just now</span>
                </div>
                <p>I’ve been wanting to watch Interstellar again. Anyone up for a watch together tonight?</p>
                <div className="l-world-post-foot">
                  <span className="l-world-movie">Interstellar</span>
                  <span className="l-world-interest">I'm interested</span>
                </div>
              </div>
            </article>
            <article className="l-world-post">
              <span className="l-world-avatar" aria-hidden="true">SW</span>
              <div className="l-world-post-body">
                <div className="l-world-post-head">
                  <div><strong>Sarah Williams</strong><small><i /> Online · United Kingdom</small></div>
                  <span className="l-world-time">Just now</span>
                </div>
                <p>Want to watch Batman tonight? Preferably The Dark Knight. Anyone interested?</p>
                <div className="l-world-post-foot">
                  <span className="l-world-movie">The Dark Knight</span>
                  <span className="l-world-interest">I'm interested</span>
                </div>
              </div>
            </article>
            <article className="l-world-post">
              <span className="l-world-avatar" aria-hidden="true">DC</span>
              <div className="l-world-post-body">
                <div className="l-world-post-head">
                  <div><strong>Daniel Carter</strong><small><i /> Online · United States</small></div>
                  <span className="l-world-time">Just now</span>
                </div>
                <p>Anyone up for Fight Club? Need company for this masterpiece.</p>
                <div className="l-world-post-foot">
                  <span className="l-world-movie">Fight Club</span>
                  <span className="l-world-interest">I'm interested</span>
                </div>
              </div>
            </article>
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
        <section className="l-faq content-width" id="supported-sites">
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

        
{/* Community */}
<section className="l-community" id="about" data-reveal>
  <div className="l-community-copy">
    <h2>Join the community</h2>
    <p>
      Chat with other users, get updates, and share feedback directly with the developer.
    </p>

    <div className="l-community-stats">
      <div>
        <strong>3,000+</strong>
        <span>People in our community</span>
      </div>
      <div>
        <strong>One place.</strong>
        <span>To feel closer</span>
      </div>
    </div>
  </div>

  <a
    className="l-community-link"
    href="https://www.instagram.com/inflixclub/"
    target="_blank"
    rel="noopener noreferrer"
  >
    <Instagram size={19} />
    <span>Follow on Instagram</span>
    <ArrowUpRight size={17} />
  </a>
</section>




{/* 11. The cinematic ending */}
<section className="l-finale" data-progress>
  <div className="l-finale-bg" aria-hidden="true">
    <img src="/images/music-desktop.webp" alt="" loading="lazy" />
  </div>

  <div className="l-finale-in">
    <span className="l-pill l-glass" data-reveal>
      Tonight, together
    </span>

    <h2 className="l-finale-h">
      <span data-reveal style={delay(0)}>Your people.</span>{' '}
      <span data-reveal style={delay(1)}>One room. Tonight.</span>
    </h2>

<p className="l-finale-p" data-reveal style={delay(3)}>
  Create a room, share a link, and bring everyone together. Watch your favourite
  <br />
  movies, videos, and live streams in perfect sync, whether you're across the street or miles apart.
  <br />
  No sign-up, no complicated setup - just your people, one room, and chill.
</p>
  </div>
</section>

{/* 12. Footer — separate from the cinematic image */}
<footer className="l-finale-footer">
  <div className="l-finale-footer-inner">
    <div className="l-finale-footer-main">

      <div className="l-footer-brand">
        <Brand />

        <p>Watch together anything, anywhere, perfectly in sync.</p>
        <p className="l-footer-tagline">
        Good times. Great company. <span>Still Evolving.</span>
      </p>



<div className="l-finale-stores">
  <a className="l-store-badge" href="#app-store">
    <img
      src="https://cdn.simpleicons.org/apple/FFFFFF"
      alt=""
      aria-hidden="true"
    />
    <span className="l-store-copy">
      <small>Coming soon to the</small>
      <strong>App Store</strong>
    </span>
  </a>

  <a className="l-store-badge" href="#google-play">
    <img
      src="https://cdn.simpleicons.org/googleplay/FFFFFF"
      alt=""
      aria-hidden="true"
    />
    <span className="l-store-copy">
      <small>Coming soon to</small>
      <strong>Google Play</strong>
    </span>
  </a>
</div>


      </div>

      <div className="l-finale-links">

        <div className="l-footer-column">
          <h3>Product</h3>
          <a href="#how-it-works">How it works</a>
          <a href="#features">Features</a>
          <a href="#questions">FAQ</a>
        </div>

        <div className="l-footer-column">
          <h3>Watch together</h3>
          <a href="#questions">YouTube</a>
          <a href="#questions">Netflix</a>
          <a href="#questions">Disney+</a>
          <a href="#questions">All platforms</a>
        </div>

        <div className="l-footer-column">
          <h3>Community</h3>
          <a href="#about">Join the community</a>
          <a
            href="https://www.instagram.com/inflixclub/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Instagram
          </a>
        </div>

        <div className="l-footer-column">
          <h3>Legal</h3>
          <a href="#terms">Terms of Service</a>
          <a href="#privacy">Privacy Policy</a>
          <a href="#cookies">Cookie Policy</a>
        </div>

      </div>
    </div>

    <div className="l-finale-footer-bottom">
      <span>© 2026 INFLIX. All rights reserved.</span>
    </div>
  </div>
</footer>

          

      </main>

      {demo && (
        <Modal
          title="Same screen. Different places. One vibe."
          subtitle="Try Inflix. Watch together, vibe together. Movie nights hit different."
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
            src="/videos/inflixintro.mp4"
            muted={muted}
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setDemoError(true)}
            poster="/images/inflix-poster.webp"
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