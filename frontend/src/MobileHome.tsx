import { useEffect } from 'react';
import { ArrowUpRight } from 'lucide-react';
import './MobileHome.css';

type MobileHomeProps = {
  onCreate: () => void;
  onJoin: () => void;
  onSignIn?: () => void;
};

const highlights = [
  { title: 'All your favorites', detail: 'YouTube, Twitch, music and more.' },
  { title: 'Perfect sync', detail: 'Play, pause and seek together.' },
  { title: 'Chat & voice', detail: 'Talk while you watch.' },
];

export default function MobileHome({ onCreate, onJoin, onSignIn }: MobileHomeProps) {
  // Lock page scroll while this screen is mounted (removes the side scrollbar)
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('inflix-lock');
    document.body.classList.add('inflix-lock');
    return () => {
      root.classList.remove('inflix-lock');
      document.body.classList.remove('inflix-lock');
    };
  }, []);

  return (
    <main className="inflix-home">
      <div className="inflix-home__ambient" aria-hidden="true" />

      <div className="inflix-home__inner">
        <header className="inflix-home__header">
          <a className="inflix-home__brand" href="/" aria-label="INFLIX home">
            INFLIX
          </a>
          <button className="inflix-home__signin" type="button" onClick={onSignIn}>
            Sign in
          </button>
        </header>

        <section className="inflix-home__hero" aria-labelledby="inflix-home-title">
          <div className="inflix-home__visual" aria-label="A preview of watching together">
            <div className="inflix-home__screen inflix-home__screen--left">
              <img src="/images/music.jpg" alt="" />
            </div>
            <div className="inflix-home__screen inflix-home__screen--right">
              <img src="/images/anime.jpg" alt="" />
            </div>
            <div className="inflix-home__screen inflix-home__screen--front">
              <img src="/images/cinema.jpg" alt="" />
              <span className="inflix-home__screen-shade" />
              <span className="inflix-home__play" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.8c0-.78.85-1.26 1.52-.86l9.1 5.42a1 1 0 0 1 0 1.72l-9.1 5.42A1 1 0 0 1 8 16.64V5.8Z" />
                </svg>
              </span>
              <span className="inflix-home__screen-caption">ONE ROOM. EVERYONE.</span>
            </div>
          </div>

          <div className="inflix-home__welcome">
            <p className="inflix-home__eyebrow">YOUR PEOPLE. YOUR MOMENT.</p>
            <h1 id="inflix-home-title">
              Watch together,
              <span>in sync.</span>
            </h1>
            <p className="inflix-home__description">
              Create a room, share the code, and enjoy the moment together.
            </p>
          </div>
        </section>

        <section className="inflix-home__highlights" aria-label="Why INFLIX">
          {highlights.map((item) => (
            <article className="inflix-home__highlight" key={item.title}>
              <h2>{item.title}</h2>
              <p>{item.detail}</p>
            </article>
          ))}
        </section>

        <section className="inflix-home__actions" aria-label="Get started">
          <button className="inflix-home__primary" type="button" onClick={onCreate}>
            <span>Start watching</span>
            <ArrowUpRight size={21} strokeWidth={2} />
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