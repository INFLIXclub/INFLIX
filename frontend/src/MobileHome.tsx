import { useEffect, useState, type CSSProperties } from 'react';
import { ArrowUpRight, LogOut } from 'lucide-react';
import { useLockScroll } from './useLockScroll';
import './MobileHome.css';

type MobileHomeUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
};

type MobileHomeProps = {
  onCreate: () => void;
  onJoin: () => void;
  onSignIn?: () => void;
  authUser?: MobileHomeUser | null;
  onAccountLogout?: () => Promise<void> | void;
};

const highlights = [
  { title: 'All your favorites', detail: 'YouTube, Twitch, music and more.' },
  { title: 'Perfect sync', detail: 'Play, pause and seek together.' },
  { title: 'Chat & voice', detail: 'Talk while you watch.' },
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

/**
 * Rotating headline. Each pair flips in letter by letter, holds, then the next pair
 * starts flipping in while the previous one is still flipping out, so there is never
 * an empty beat in between.
 */
function RotatingHeadline() {
  const [{ current, leaving }, setState] = useState<{ current: number; leaving: number | null }>({
    current: 0,
    leaving: null,
  });

  useEffect(() => {
    const next = window.setTimeout(
      () => setState((s) => ({ current: (s.current + 1) % HERO_HEADLINES.length, leaving: s.current })),
      4400,
    );
    return () => window.clearTimeout(next);
  }, [current]);

  useEffect(() => {
    if (leaving === null) return;
    const done = window.setTimeout(() => setState((s) => ({ ...s, leaving: null })), 1800);
    return () => window.clearTimeout(done);
  }, [leaving]);

  const letters = (text: string, key: string, line: number) =>
    Array.from(text).map((char, i) => (
      <span
        key={`${key}-${line}-${i}`}
        className="inflix-home__letter"
        style={{ '--d': `${(i + line * 4) * 28}ms` } as CSSProperties}
      >
        {char === ' ' ? '\u00A0' : char}
      </span>
    ));

  const renderPair = (pairIndex: number, phase: 'enter' | 'exit') => {
    const [first, second] = HERO_HEADLINES[pairIndex];
    const key = `${phase}-${pairIndex}`;
    return (
      <>
        <span className="inflix-home__line" style={{ '--l': 0 } as CSSProperties} aria-hidden="true">{letters(first, key, 0)}</span>
        <span className="inflix-home__line" style={{ '--l': 1 } as CSSProperties} aria-hidden="true">{letters(second, key, 1)}</span>
      </>
    );
  };

  const [first, second] = HERO_HEADLINES[current];

  return (
    <div className="inflix-home__headlines">
      {leaving !== null && (
        <div className="inflix-home__headline is-exit" key={`leave-${leaving}`} aria-hidden="true">
          {renderPair(leaving, 'exit')}
        </div>
      )}
      <h1
        id="inflix-home-title"
        className="inflix-home__headline is-enter"
        key={`enter-${current}`}
        aria-label={`${first} ${second}`}
      >
        {renderPair(current, 'enter')}
      </h1>
    </div>
  );
}

export default function MobileHome({
  onCreate,
  onJoin,
  onSignIn,
  authUser = null,
  onAccountLogout,
}: MobileHomeProps) {
  useLockScroll();
  const [accountOpen, setAccountOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [accountError, setAccountError] = useState('');

  const handleLogout = async () => {
    if (!onAccountLogout || logoutBusy) return;
    setLogoutBusy(true);
    setAccountError('');
    try {
      await onAccountLogout();
      setAccountOpen(false);
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : 'Could not log out. Please try again.');
    } finally {
      setLogoutBusy(false);
    }
  };

  return (
    <main className="inflix-home">
      <div className="inflix-home__ambient" aria-hidden="true" />
      <div className="inflix-home__inner">
        <header className="inflix-home__header">
          <a className="inflix-home__brand" href="/" aria-label="INFLIX home">INFLIX</a>
          <div className="inflix-home__account">
            {authUser ? (
              <>
                <button
                  className="inflix-home__avatar"
                  type="button"
                  onClick={() => { setAccountOpen((open) => !open); setAccountError(''); }}
                  aria-label="Open account menu"
                  aria-expanded={accountOpen}
                >
                  {authUser.avatarUrl ? (
                    <img src={authUser.avatarUrl} alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span>{(authUser.displayName || authUser.email || 'U').trim().charAt(0).toUpperCase()}</span>
                  )}
                </button>
                {accountOpen && (
                  <div className="inflix-home__account-menu">
                    <div className="inflix-home__account-greeting">
                      <strong>Hi, {(authUser.displayName || '').trim().split(/\s+/)[0] || 'there'}</strong>
                      <span>Good to see you again.</span>
                    </div>
                    {accountError && <p role="alert">{accountError}</p>}
                    <button type="button" onClick={handleLogout} disabled={logoutBusy}>
                      <LogOut size={16} />
                      <span>{logoutBusy ? 'Logging out…' : 'Log out'}</span>
                    </button>
                  </div>
                )}
              </>
            ) : (
              <button className="inflix-home__signin" type="button" onClick={onSignIn}>Sign in</button>
            )}
          </div>
        </header>

        {/* ---- Middle: hero visual, headline, highlights ---- */}
        <section className="inflix-home__hero" aria-labelledby="inflix-home-title">
          <div className="inflix-home__visual" aria-label="A preview of watching together">
            <div className="inflix-home__screen inflix-home__screen--main">
              <img src="/images/cinema.jpg" alt="" />
              <span className="inflix-home__screen-shade" />
              <span className="inflix-home__screen-caption">One room. Everyone.</span>
            </div>
            <div className="inflix-home__screen inflix-home__screen--top">
              <img src="/images/music.jpg" alt="" />
              <span className="inflix-home__screen-shade" />
              <span className="inflix-home__screen-caption">Live music.</span>
            </div>
            <div className="inflix-home__screen inflix-home__screen--low">
              <img src="/images/anime.jpg" alt="" />
              <span className="inflix-home__screen-shade" />
              <span className="inflix-home__screen-caption">Anime night.</span>
            </div>
            <div className="inflix-home__screen inflix-home__screen--fourth">
              {/* Swap this image for your own: /images/your-photo.jpg */}
              <img src="/images/adventure.jpg" alt="" />
              <span className="inflix-home__screen-shade" />
              <span className="inflix-home__screen-caption">Hangouts.</span>
            </div>
          </div>
          <div className="inflix-home__welcome">
            <RotatingHeadline />
            <p className="inflix-home__description">
              <span>Create a room, share the code, paste a link</span>
              <span>and enjoy every moment together.</span>
            </p>
          </div>
        </section>

        <section className="inflix-home__highlights" aria-label="Why INFLIX">
          {highlights.map(({ title, detail }) => (
            <article className="inflix-home__highlight" key={title}>
              <h2>{title}</h2>
              <p>{detail}</p>
            </article>
          ))}
        </section>

        <section className="inflix-home__actions" aria-label="Get started">
          <button className="inflix-home__primary" type="button" onClick={onCreate}>
            <span>Start watching</span><ArrowUpRight size={21} strokeWidth={2} />
          </button>
          <button className="inflix-home__secondary" type="button" onClick={onJoin}>
            Have a code? <span>Join</span>
          </button>
        </section>
        <footer className="inflix-home__footer">Made for watching together.</footer>
      </div>
    </main>
  );
}