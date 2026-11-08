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
import { ArrowRight, ArrowUpRight, Pause, Play, Plus, Volume2, VolumeX } from 'lucide-react';
import { Brand, Modal } from './components';
import { samples } from './lib';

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

const features = [
  { title: 'Perfectly in the moment', text: 'Play, pause and seek land for everyone at once.' },
  { title: 'Chat, laugh, react', text: 'Live chat and quick reactions, right over the picture.' },
  { title: 'See your people', text: 'Voice and video, whenever you’d like them.' },
  { title: 'Your room. Your rules.', text: 'Private by default. Lock it whenever you want.' },
];

const steps = [
  {
    title: 'Make room for good company.',
    text: 'Give yourself a name and open your room. It’s your space, from the very first click.',
  },
  {
    title: 'Send a little “come over.”',
    text: 'Share your room link or code. Your friends can hop in from wherever they are.',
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
  { name: 'You', initial: 'Yo', tone: 'peach' },
  { name: 'Lelouch', initial: 'Le', tone: 'sage' },
  { name: 'Yuuihci', initial: 'Yu', tone: 'lavender' },
  { name: 'Light', initial: 'Li', tone: 'blue' },
];

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Scroll choreography, kept deliberately small:
 * - elements marked [data-reveal] get data-in="true" once, when they enter the viewport;
 * - elements marked [data-progress] get a --vp custom property (0 to 1) while on screen,
 *   which the stylesheet turns into parallax, scale and the word-by-word manifesto.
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
    let frame = 0;
    const update = () => {
      frame = 0;
      const vh = window.innerHeight;
      for (const node of tracked) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom < -vh * 0.25 || rect.top > vh * 1.25) continue;
        const progress =
          node.dataset.progress === 'exit'
            ? clamp(-rect.top / rect.height)
            : clamp((vh - rect.top) / (vh + rect.height));
        node.style.setProperty('--vp', progress.toFixed(4));
      }
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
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

export default function Landing({
  onCreate,
  onJoin,
}: {
  onCreate: () => void;
  onJoin: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const heroActions = useRef<HTMLDivElement>(null);
  const finale = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const video = useRef<HTMLVideoElement>(null);
  const [tab, setTab] = useState(0);
  const [faq, setFaq] = useState<number | null>(null);
  const [demo, setDemo] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [demoError, setDemoError] = useState(false);
  const [dock, setDock] = useState(false);
  const selected = categories[tab];

  useLandingMotion(root);

  // Once the hero actions have scrolled away (and until the closing frame has them again),
  // a small dock keeps Create and Join within reach.
  useEffect(() => {
    const hero = heroActions.current;
    const last = finale.current;
    if (!hero || !last || !('IntersectionObserver' in window)) return;
    const seen = { hero: true, last: false };
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === hero) seen.hero = entry.isIntersecting;
        else seen.last = entry.isIntersecting;
      }
      setDock(!seen.hero && !seen.last);
    });
    io.observe(hero);
    io.observe(last);
    return () => io.disconnect();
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
    if (event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className="landing" ref={root}>
      <header className="l-top">
        <Brand onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} />
      </header>
      <main>
        <section className="l-hero" data-progress="exit">
          <div className="l-hero-in">
            <div className="eyebrow l-kicker">
              <span className="live-dot" /> A little closer, wherever you are
            </div>
            <h1 className="l-h1" aria-label="Different places. Same moment.">
              <span className="l-line" aria-hidden="true">
                <Words text="Different places." />
              </span>
              <span className="l-line" aria-hidden="true">
                <Words text="Same moment" from={2} tail={<span className="l-dot">.</span>} />
              </span>
            </h1>
            <p className="l-sub">
              Your favorite movies, music, and people. All together in one little room.
            </p>
            <div className="l-actions" ref={heroActions}>
              <Actions onCreate={onCreate} onJoin={onJoin} />
            </div>
          </div>
        </section>

        <section className="l-stage" data-progress aria-label="A look inside a room">
          <div className="l-stage-in">
            <button
              className="l-screen"
              onClick={() => setDemo(true)}
              aria-label="Play a preview of Sintel"
            >
              <span className="l-frame">
                <img
                  src="/images/mountains.jpg"
                  alt="A dramatic mountain peak rising into sunlit clouds"
                />
              </span>
              <span className="l-shade" />
              <span className="l-live">
                <span className="live-dot" /> In sync
              </span>
              <span className="l-room">Friday, with the favorites</span>
              <span className="l-play">
                <Play size={28} fill="currentColor" />
              </span>
              <span className="l-cap">
                <strong>A little escape</strong>
                <small>A big world. Better together.</small>
              </span>
              <span className="l-time">
                02:34 <span>/ 14:48</span>
              </span>
              <span className="l-bar">
                <i />
                <b />
              </span>
            </button>
            <div className="l-people" aria-hidden="true">
              {people.map((person, i) => (
                <span className={`l-tile ${person.tone} ${i === 0 ? 'l-you' : ''}`} key={person.name}>
                  {person.initial}
                  <small>{person.name}</small>
                </span>
              ))}
            </div>
            <div className="l-chat" aria-hidden="true" data-reveal style={{ '--d': 6 } as CSSProperties}>
              <span className="l-chat-av sage">Le</span>
              <div className="l-chat-bubble">
                <strong>Lelouch</strong>
                <p>Okay, everyone ready?</p>
              </div>
            </div>
          </div>
        </section>

        <section className="l-features content-width" aria-label="What a room gives you">
          <ul>
            {features.map((feature, i) => (
              <li key={feature.title} data-reveal style={{ '--d': i } as CSSProperties}>
                <p className="l-feat-t">{feature.title}</p>
                <p className="l-feat-p">{feature.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="l-manifesto content-width" data-progress>
          <p className="l-statement">
            <Lit text="Distance shouldn’t get the best seat." />
          </p>
        </section>

        <section className="l-how content-width" id="how-it-works">
          <div className="l-sticky" data-reveal>
            <span className="eyebrow l-eyebrow">Less setup. More together.</span>
            <h2 className="l-h2">Three steps. A whole lot closer.</h2>
            <p className="l-lede">
              No downloads. No “what’s your password?” Just send the link and settle in.
            </p>
          </div>
          <ol className="l-steps">
            {steps.map((step, i) => (
              <li className="l-row" key={step.title} data-reveal>
                <span className="l-num">0{i + 1}</span>
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                  {i === 0 ? (
                    <button className="l-link" onClick={onCreate}>
                      Create your room <ArrowRight size={16} />
                    </button>
                  ) : (
                    <span className="l-note">{step.note}</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="l-moments content-width" id="made-for-you">
          <div className="l-moments-head" data-reveal>
            <span className="eyebrow l-eyebrow">It’s not just what you watch</span>
            <h2 className="l-h2">It’s who you share it with.</h2>
          </div>
          <div className="l-tabs" role="tablist" aria-label="Ways to spend time together">
            {categories.map((c, i) => (
              <button
                key={c.name}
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
                {c.name}
              </button>
            ))}
          </div>
          <div
            className="l-panel"
            id="moment-panel"
            role="tabpanel"
            aria-labelledby={`moment-tab-${tab}`}
            data-progress
          >
            {categories.map((c, i) => (
              <div className="l-panel-img" data-on={tab === i} key={c.image}>
                <img src={`/images/${c.image}.jpg`} alt={tab === i ? c.alt : ''} loading="lazy" />
              </div>
            ))}
            <div className="l-panel-copy" key={tab}>
              <span className="eyebrow">{selected.tag}</span>
              <h3>{selected.title}</h3>
              <p>{selected.text}</p>
              <button className="button secondary" onClick={onCreate}>
                Get everyone together <ArrowUpRight size={17} />
              </button>
            </div>
          </div>
        </section>

        <section className="l-faq content-width" id="questions">
          <div className="l-sticky" data-reveal>
            <span className="eyebrow l-eyebrow">A few things, before play</span>
            <h2 className="l-h2">Glad you asked.</h2>
            <p className="l-lede">Less wondering. More time with your people.</p>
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

        <section className="l-finale" ref={finale} data-progress>
          <div className="l-finale-card">
            <div className="l-finale-bg">
              <img src="/images/mountains.jpg" alt="" loading="lazy" />
            </div>
            <div className="l-finale-copy">
              <div className="eyebrow l-kicker" style={{ animation: 'none' }}>
                The distance can wait.
              </div>
              <h2 className="l-finale-h">
                <span data-reveal style={{ '--d': 0 } as CSSProperties}>
                  Your people.
                </span>{' '}
                <span data-reveal style={{ '--d': 1 } as CSSProperties}>
                  One room.
                </span>{' '}
                <span data-reveal style={{ '--d': 2 } as CSSProperties}>
                  A really good time.
                </span>
              </h2>
              <div className="l-actions" data-reveal style={{ '--d': 4 } as CSSProperties}>
                <Actions onCreate={onCreate} onJoin={onJoin} />
              </div>
              <p className="l-finale-note">No sign-up. No fuss. Just press play.</p>
            </div>
          </div>
        </section>
      </main>

      <footer className="l-foot content-width">
        <Brand onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} />
        <span>A little closer, wherever you are.</span>
      </footer>

      <div className="l-dock" data-on={dock} inert={!dock}>
        <button className="button primary" onClick={onCreate}>
          Create a room <ArrowUpRight size={16} />
        </button>
        <button className="button secondary" onClick={onJoin}>
          Join a room
        </button>
      </div>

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
        >
          <video
            ref={video}
            src={samples[0].url}
            muted={muted}
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setDemoError(true)}
            poster="/images/mountains.jpg"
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
    </div>
  );
}