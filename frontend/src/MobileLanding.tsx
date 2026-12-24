import './LandingParallax.css';
import './MobileLanding.css';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  type FormEvent,
} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Instagram,
  Play,
  Radio,
  UsersRound,
  Lightbulb,
  Bug,
  MessageCircle,
  Send,
  Check,
} from 'lucide-react';
import { Brand } from './components';
import InstallPill from './InstallPill';

/* ------------------------------------------------------------------ content */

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

const MENU_LINKS = [
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Features', href: '#made-for-you' },
  { label: 'Community', href: '#community' },
];

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/* ------------------------------------------------------------------- motion */

/**
 * Scroll choreography, kept deliberately small:
 * - elements marked [data-reveal] get data-in="true" once, when they enter the viewport;
 * - elements marked [data-progress] get a --vp custom property (0 to 1) while on screen,
 *   which the stylesheet turns into parallax and the lit manifesto. The value is eased toward
 *   where the scroll position says it should be, so the motion glides instead of snapping;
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

/* --------------------------------------------------------------- small parts */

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

// Keep these values identical to the MobileHome headline animation.
const LETTER_STEP = 28;
const FLIP_MS = 800;
const lastHeadlineDelay = (pair: readonly string[]) =>
  Math.max(
    ...pair.map(
      (text, line) => (Array.from(text).length - 1 + line * 4) * LETTER_STEP,
    ),
  );

/** Two headline lines that flip in letter by letter, hold, then flip out in reverse. */
function RotatingHeroHeadline() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [phase, setPhase] = useState<'enter' | 'exit'>('enter');

  useEffect(() => {
    // Match MobileHome: reduced-motion users see the first pair without animation.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const exitMs = lastHeadlineDelay(HERO_HEADLINES[activeIndex]) + FLIP_MS;
    const exitTimer = window.setTimeout(() => setPhase('exit'), 3900);
    const nextTimer = window.setTimeout(() => {
      setActiveIndex((current) => (current + 1) % HERO_HEADLINES.length);
      setPhase('enter');
    }, 3900 + exitMs);

    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(nextTimer);
    };
  }, [activeIndex]);

  const [firstLine, secondLine] = HERO_HEADLINES[activeIndex];
  const maxDelay = lastHeadlineDelay(HERO_HEADLINES[activeIndex]);

  const renderLetters = (value: string, line: number) =>
    Array.from(value).map((char, index) => (
      <span
        key={`${activeIndex}-${line}-${index}`}
        className="l-letter"
        style={{ '--d': `${(index + line * 4) * LETTER_STEP}ms` } as CSSProperties}
      >
        {char === ' ' ? '\u00A0' : char}
      </span>
    ));

  return (
    <h1
      className={`l-h1 l-rotating-headline is-${phase}`}
      aria-label={`${firstLine} ${secondLine}`}
      style={{ '--dmax': `${maxDelay}ms` } as CSSProperties}
    >
      <span className="l-line" aria-hidden="true">
        {renderLetters(firstLine, 0)}
      </span>
      <span className="l-line" aria-hidden="true">
        {renderLetters(secondLine, 1)}
      </span>
    </h1>
  );
}

/* ---------------------------------------------------------------------- page */

export default function MobileLanding({
  onCreate,
  onJoin,
  onSignUp,
  authUser,
  onAccountLogout,
}: {
  onCreate: () => void;
  onJoin: () => void;
  authUser?: { id: string; email: string; displayName: string; avatarUrl?: string | null } | null;
  // Wire these to your account screens. Until they are, the buttons show a short notice.
  onLogin?: () => void;
  onSignUp?: () => void;
  onAccountLogout?: () => Promise<void> | void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [tab, setTab] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [installVisible, setInstallVisible] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackCategory, setFeedbackCategory] = useState<'bug' | 'feature' | 'other'>('other');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackStatus, setFeedbackStatus] = useState<'idle' | 'sending' | 'success' | 'error'>('idle');
  const [feedbackError, setFeedbackError] = useState('');
  const selected = categories[tab];

  useLandingMotion(root);

  // Reveal the install prompt on scroll or after a short delay.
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

  // Progressive navbar reveal. The current scroll position is always the
  // source of truth, so closing the menu restores the exact stage immediately.
  useEffect(() => {
    const node = header.current;
    if (!node) return;

    const syncStages = () => {
      const y = window.scrollY;
      const viewport = window.innerHeight;
      const hasMoved = y > 8;

      // Keep the actions on separate scroll stages. A normal first swipe can
      // cross 0.5 viewport, but should not reveal Join at the same time.
      node.classList.toggle('show-create', hasMoved && y > viewport * 0.5);
      node.classList.toggle('show-join', hasMoved && y > viewport * 1.5);
    };

    const onScroll = () => syncStages();
    syncStages();
    window.addEventListener('scroll', onScroll, { passive: true });

    // Expose a tiny local sync hook so the menu can restore the stage on close.
    const syncEvent = () => syncStages();
    window.addEventListener('mobile-nav-sync', syncEvent);

    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('mobile-nav-sync', syncEvent);
    };
  }, []);

  // While the menu is open the page behind it stays put, and Escape closes it.
  useEffect(() => {
    if (!menuOpen) return;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setFeedbackOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.documentElement.style.overflow = overflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Close the compact menu when the visitor taps anywhere outside the pill/menu.
  useEffect(() => {
    if (!menuOpen) return;

    const onOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;

      const headerNode = header.current;
      const menuNode = document.getElementById('m-menu');

      if (headerNode?.contains(target) || menuNode?.contains(target)) return;
      setMenuOpen(false);
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('mobile-nav-sync'));
      });
    };

    document.addEventListener('pointerdown', onOutsidePointer, true);
    return () => document.removeEventListener('pointerdown', onOutsidePointer, true);
  }, [menuOpen]);

  // Escape also closes the feedback sheet after the menu itself has closed.
  useEffect(() => {
    if (!feedbackOpen) return;
    const onFeedbackKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setFeedbackOpen(false);
    };
    window.addEventListener('keydown', onFeedbackKeyDown);
    return () => window.removeEventListener('keydown', onFeedbackKeyDown);
  }, [feedbackOpen]);

  // A short notice for the account buttons until they are connected.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const closeMenu = () => {
    setMenuOpen(false);
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('mobile-nav-sync'));
    });
  };
  const signUp = () => {
    closeMenu();
    if (onSignUp) onSignUp();
    else setNotice('Accounts aren’t available yet.');
  };

  const signOut = async () => {
    closeMenu();
    if (!onAccountLogout) {
      setNotice('Logout is not connected yet.');
      return;
    }
    try {
      await onAccountLogout();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not log out. Please try again.');
    }
  };

  const closeFeedback = () => {
    setFeedbackOpen(false);
    setFeedbackError('');
    if (feedbackStatus !== 'sending') setFeedbackStatus('idle');
  };

  const submitMobileFeedback = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (feedbackMessage.trim().length < 5) {
      setFeedbackError('Please write at least 5 characters.');
      return;
    }
    setFeedbackStatus('sending');
    setFeedbackError('');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: feedbackCategory,
          message: feedbackMessage.trim(),
          email: null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not send feedback. Please try again.');
      setFeedbackStatus('success');
      setFeedbackMessage('');
    } catch (error) {
      setFeedbackStatus('error');
      setFeedbackError(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
    }
  };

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
    <div className="landing mobile-landing" ref={root}>
      {/* A hairline that fills as you read down the page. */}
      <div className="l-progress" aria-hidden="true">
        <i />
      </div>

      {/* Slim glass capsule: INFLIX, then Create, then Join as the visitor scrolls. */}
      <header className={`m-header ${authUser ? 'has-account' : ''} ${menuOpen ? 'is-menu-open' : ''}`} ref={header}>
        <div className="m-header-bar">
          <button
            type="button"
            className="m-brand"
            onClick={() => {
              closeMenu();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            aria-label="INFLIX, back to the top"
          >
            <svg
  className="m-brand-logo"
  viewBox="110 150 300 220"
  fill="none"
  aria-hidden="true"
>
  <defs>
    <linearGradient id="inflix-mark-red" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stopColor="#FF1825" />
      <stop offset=".55" stopColor="#ED0018" />
      <stop offset="1" stopColor="#BD0016" />
    </linearGradient>
  </defs>

  <rect
    x="122"
    y="161"
    width="58"
    height="190"
    rx="29"
    fill="url(#inflix-mark-red)"
  />

  <path
    d="M216 312 V194 C216 171 235 166 252 185 L337 282 C351 298 355 284 355 268 V194"
    transform="translate(8 10)"
    fill="none"
    stroke="url(#inflix-mark-red)"
    strokeWidth="58"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
</svg>
            <span>INFLIX</span>
          </button>

          <div className="m-room-actions" aria-label="Room actions">
            <button
              type="button"
              className="m-room-action m-room-action--join"
              onClick={onJoin}
            >
              Join room
            </button>
            <button
              type="button"
              className="m-room-action m-room-action--create"
              onClick={onCreate}
            >
              Create room
              <ArrowUpRight size={12} />
            </button>
          </div>

<button
            type="button"
            className={`m-burger ${authUser ? 'm-burger--account' : ''}`}
            onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
            aria-label={menuOpen ? 'Close menu' : authUser ? `Open account menu for ${authUser.displayName || authUser.email}` : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="m-menu"
            title={authUser ? authUser.email : 'Open menu'}
          >
            {authUser ? (
              authUser.avatarUrl ? (
                <img className="m-account-avatar" src={authUser.avatarUrl} alt="" referrerPolicy="no-referrer" />
              ) : (
                <span className="m-account-avatar m-account-avatar--fallback" aria-hidden="true">
                  {(authUser.displayName || authUser.email || 'U').trim().charAt(0).toUpperCase()}
                </span>
              )
            ) : (
              <>
                <span className="m-burger-line m-burger-line--long" />
                <span className="m-burger-line m-burger-line--short" />
              </>
            )}
          </button>
        </div>
      </header>

      {/* Compact dropdown menu — not a full-screen sheet. */}
      <div
        className="m-menu"
        id="m-menu"
        data-open={menuOpen}
        role="dialog"
        aria-modal="false"
        aria-label="Menu"
      >
        <nav className="m-menu-links" aria-label="Sections">
          {MENU_LINKS.map((link, i) => (
            <a
              key={link.href}
              className="m-menu-item"
              style={{ '--i': i } as CSSProperties}
              href={link.href}
              onClick={closeMenu}
            >
              <span>{link.label}</span>
              <ArrowUpRight size={15} />
            </a>
          ))}
        </nav>
        <div className="m-menu-auth" aria-label="Menu actions">
          <button
            type="button"
            className="m-menu-auth__pill m-menu-auth__feedback"
            onClick={() => {
              closeMenu();
              setFeedbackOpen(true);
            }}
            aria-label="Send feedback"
          >
            <Lightbulb size={17} strokeWidth={1.9} />
          </button>
          <button
            type="button"
            className="m-menu-auth__pill m-menu-auth__signup"
            onClick={authUser ? signOut : signUp}
          >
            {authUser ? 'Log out' : 'Sign up'}
          </button>
        </div>
      </div>

      {feedbackOpen && (
        <div
          className="m-feedback-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeFeedback();
          }}
        >
          <section className="m-feedback-panel" role="dialog" aria-modal="true" aria-label="Send feedback">
            {feedbackStatus === 'success' ? (
              <div className="m-feedback-success" role="status">
                <Check size={22} />
                <p>Thanks for your feedback.</p>
                <button type="button" onClick={closeFeedback}>Done</button>
              </div>
            ) : (
              <>
                <div className="m-feedback-heading">FEEDBACK</div>
                <form onSubmit={submitMobileFeedback}>
                  <p className="m-feedback-question">Help us make INFLIX better.</p>
                  <div className="m-feedback-categories">
                    {([
                      { id: 'bug', label: 'Bug', Icon: Bug },
                      { id: 'feature', label: 'Feature idea', Icon: Lightbulb },
                      { id: 'other', label: 'Other', Icon: MessageCircle },
                    ] as const).map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        className={`m-feedback-category ${feedbackCategory === id ? 'is-selected' : ''}`}
                        onClick={() => setFeedbackCategory(id)}
                        aria-pressed={feedbackCategory === id}
                      >
                        <Icon size={13} />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                  <textarea
                    className="m-feedback-textarea"
                    placeholder="Talk to us..."
                    value={feedbackMessage}
                    onChange={(event) => setFeedbackMessage(event.target.value)}
                    maxLength={2000}
                    rows={4}
                  />
                  {feedbackError && <p className="m-feedback-error" role="alert">{feedbackError}</p>}
                  <div className="m-feedback-actions">
                    <button type="submit" className="m-feedback-submit" disabled={feedbackStatus === 'sending' || feedbackMessage.trim().length < 5}>
                      {feedbackStatus === 'sending' ? 'Sending...' : 'Send'}
                      {feedbackStatus !== 'sending' && <Send size={13} />}
                    </button>
                    <button type="button" className="m-feedback-skip" onClick={closeFeedback}>Cancel</button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      )}

      {notice && (
        <div className="m-toast" role="status">
          {notice}
        </div>
      )}

      <main>
        {/* 1. Hero */}
        <section className="l-hero" data-progress="exit">
          <div className="l-hero-bg" aria-hidden="true">
            <img src="/images/cinema-mobile.webp" alt="" />
          </div>

          <div className="l-feature-orbit" aria-label="INFLIX features">
            <div className="l-orbit-pill l-orbit-one">
              <Play size={12} strokeWidth={1.9} />
              <span>Movies &amp; Shows</span>
            </div>
            <div className="l-orbit-pill l-orbit-two">
              <Radio size={12} strokeWidth={1.9} />
              <span>Live Streams</span>
            </div>
            <div className="l-orbit-pill l-orbit-three">
              <UsersRound size={13} strokeWidth={1.9} />
              <span>With Your People</span>
            </div>
          </div>

          <div className="l-hero-in">
            <span className="l-hero-eyebrow">
              THE WATCH-TOGETHER PLATFORM
            </span>
            <RotatingHeroHeadline />

            <p className="l-sub">
              Movies, videos and live streams, all in perfect sync.
              Share a link, bring your favorite people together, and press play.
              From movie nights to live events, make every moment feel closer.
            </p>

            <div className="l-actions">
              <Actions onCreate={onCreate} onJoin={onJoin} />
            </div>
            <div className="l-hero-trust" aria-label="INFLIX benefits">
              <span>No sign-up needed</span>
              <i aria-hidden="true" />
              <span>100+ supported sites</span>
              <i aria-hidden="true" />
              <span>Enjoy together</span>
            </div>
          </div>

          <div className="l-hero-chip l-glass" aria-hidden="true">
            No tickets. No distance. Just INFLIX.
          </div>
        </section>

        {/* 2. A single line, lit word by word */}
        <section className="l-manifesto content-width" data-progress>
          <p className="l-statement">
            <Lit text="Distance shouldn’t get the best seat." />
          </p>
        </section>

        {/* 3. How it works: large numerals, alternating sides */}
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

        {/* 4. In sync: two screens, one clock */}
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
                <img src="/images/adventure-mobile.webp" alt="" loading="lazy" />
                <span className="l-dev-bar">
                  <i />
                </span>
                <span className="l-dev-time">12:48</span>
              </div>
            </div>
            <div className="l-dev l-phone">
              <div className="l-dev-screen">
                <img src="/images/adventure-mobile.webp" alt="" loading="lazy" />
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

        {/* 5. Moments: a large selector beside one image */}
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
                  <img src={`/images/${c.image}-mobile.webp`} alt={tab === i ? c.alt : ''} loading="lazy" />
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

        {/* 6. Together: chat, laughter and reactions over the picture */}
        <section className="l-together" data-progress>
          <div className="l-together-bg" aria-hidden="true">
            <img src="/images/anime-mobile.webp" alt="" loading="lazy" />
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
        <section className="l-new-feature l-izo content-width">
          <div className="l-new-copy" data-reveal>
            <span className="l-kick">Meet IZO</span>
            <h2 className="l-h2">Every story sparks a little curiosity.</h2>
            <p className="l-lede">Find your next favorite movie, explore characters, unravel endings or ask anything on your mind. All without leaving INFLIX.</p>
            <div className="l-new-notes">
              <p><strong>Private AI.</strong> Just you and IZO.</p>
              <p><strong>Room AI.</strong> A conversation with everyone in your room.</p>
            </div>
          </div>
          <div className="l-new-art l-izo-art" data-reveal aria-label="Example IZO conversations">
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
          <div className="l-new-art l-world-art" aria-label="Example discovery posts">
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

        {/* 7. Community */}
        <section className="l-community" id="community" data-reveal>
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

        {/* 8. The cinematic ending */}
        <section className="l-finale" data-progress>
          <div className="l-finale-bg" aria-hidden="true">
            <img src="/images/music-mobile.webp" alt="" loading="lazy" />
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
                One room. Tonight.
              </span>
            </h2>

            <p className="l-finale-p" data-reveal style={delay(3)}>
              Create a room, share a link, and bring everyone together. Watch your favourite movies,
              videos, and live streams in perfect sync, whether you’re across the street or miles
              apart. No sign-up, no complicated setup - just your people, one room, and chill.
            </p>
          </div>
        </section>

        {/* 9. Footer, separate from the cinematic image */}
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
                  <a href="#made-for-you">Features</a>
                  <a href="#community">Community</a>
                </div>

                {/* What actually plays in a room. Subscription streaming services aren't supported. */}
                <div className="l-footer-column">
                  <h3>Watch together</h3>
                  <a href="#how-it-works">YouTube</a>
                  <a href="#how-it-works">Vimeo</a>
                  <a href="#how-it-works">Twitch</a>
                  <a href="#how-it-works">Facebook</a>
                  <a href="#how-it-works">Your own files</a>
                </div>

                <div className="l-footer-column">
                  <h3>Community</h3>
                  <a href="#community">Join the community</a>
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

      {installVisible && <InstallPill placement="floating" dismissible animated />}
    </div>
  );
}