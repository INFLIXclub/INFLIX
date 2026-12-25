import { type RefObject, useMemo, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { Compass, Film, UsersRound, Zap, Inbox, Layers, MessageCircle, UserRound } from 'lucide-react';
import WorldSpace, { type Snapshot, preloadWorld } from './WorldSpace';

import './WorldPanel.css';

const sections = [
  {
    name: 'Discovery',
    icon: Compass,
    description: 'Find people who want to watch the same movies and series as you.',
  },
  {
    name: 'Requests',
    icon: Inbox,
    description: 'Review invitations you’ve received and follow requests you’ve sent.',
  },
  {
    name: 'My Posts',
    icon: Layers,
    description: 'Invite someone to watch with you. Each invitation lasts 24 hours.',
  },
  {
    name: 'Connections',
    icon: MessageCircle,
    description: 'Chat privately with accepted partners and plan a time to watch.',
  },
  {
    name: 'My Profile',
    icon: UserRound,
    description: 'Share your favourite films, languages and watching preferences.',
  },
] as const;

const welcomeSections = [...sections.slice(1), sections[0]];

type Section = (typeof sections)[number];
type Props = {
  roomCode: string;
  open: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  onExited: () => void;
  accountId?: string;
  authOpen: boolean;
  signIn: () => void;
  close: () => void;
};

const revealMs = 320;
const reveal = [
  { transform: 'translateY(12px) scale(0.965)', opacity: 0 },
  { transform: 'translateY(0) scale(1)', opacity: 1 },
];

export default function WorldPanel({
  roomCode,
  open,
  trigger,
  onExited,
  accountId,
  authOpen,
  signIn,
  close,
}: Props) {
  const [section, setSection] = useState<Section | null>(null);
  const [reset, restart] = useState(0);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const cache = useMemo(() => new Map<string, Snapshot>(), [accountId]);
  const pages = useRef<HTMLDivElement>(null);
  const [adjacent, preview] = useState<Section | null>(null);
  useEffect(() => {
    if (!accountId || !open) return;
    for (const item of sections) void preloadWorld(accountId, item.name, cache);
  }, [accountId, open, cache]);
  const settling = useRef<Animation | null>(null);
  function finishDrag(next?: Section) {
    swipe.current = null;
    const track = pages.current;
    if (!track || !section || settling.current) return;
    const dx = parseFloat(track.style.getPropertyValue('--drag')) || 0;
    const goal = next
      ? Math.sign(sections.indexOf(section) - sections.indexOf(next)) * track.clientWidth
      : 0;
    const commit = () => {
      settling.current = null;
      track.style.removeProperty('--drag');
      preview(null);
      if (next) select(next);
    };
    if (!dx || matchMedia('(prefers-reduced-motion: reduce)').matches) return commit();
    const slides = Array.from(track.children).map((child) => {
      const from = getComputedStyle(child).transform;
      const to = new DOMMatrix(from);
      to.m41 += goal - dx;
      return child.animate([{ transform: from }, { transform: to.toString() }], {
        duration: 175,
        easing: 'ease-out',
        fill: 'forwards',
      });
    });
    settling.current = slides[0];
    slides[0].onfinish = () => {
      slides.forEach((slide) => slide.cancel());
      commit();
    };
  }
  const pending = useRef<Section | null>(null);
  const surface = useRef<HTMLElement>(null);

  const motion = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const panel = surface.current!;
    panel.toggleAttribute('data-expanded', open);
    if (!trigger.current || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      motion.current?.cancel();
      if (!open) onExited();
      return;
    }
    let animation = motion.current;
    if (animation?.playState === 'running') {
      if (animation.playbackRate > 0 !== open) animation.reverse();
    } else {
      animation?.cancel();
      animation = panel.animate(reveal, {
        duration: revealMs,
        easing: 'cubic-bezier(.4,0,.6,1)',
        fill: 'both',
      });
      if (!open) {
        animation.currentTime = revealMs;
        animation.reverse();
      }
      motion.current = animation;
    }
    animation.onfinish = () => {
      if (!open) onExited();
      else animation.cancel();
    };
    return () => {
      animation.onfinish = null;
    };
  }, [open, trigger, onExited]);

  useEffect(() => {
    if (!open || authOpen) return;
    if (pending.current || !accountId) setSection(accountId ? pending.current : null);
    pending.current = null;
    surface.current?.focus({ preventScroll: true });
  }, [accountId, authOpen, open]);

  function select(next: Section) {
    if (settling.current) return;
    if (accountId) {
      if (section === next) restart((n) => n + 1);
      setSection(next);
    } else {
      pending.current = next;
      signIn();
    }
  }

  return (
    <section
      className="world-panel"
      ref={surface}
      aria-label="INFLIX World"
      tabIndex={-1}
      inert={!open}
      onTouchStart={(e) => {
        swipe.current = null;
        if (
          settling.current ||
          !section ||
          e.touches.length !== 1 ||
          e.currentTarget.clientWidth > 740 ||
          (e.target as Element).closest('form,dialog,input,textarea,select,.ws-thread') ||
          e.currentTarget.querySelector('form,dialog,.ws-inbox[data-open=true]')
        )
          return;
        swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }}
      onTouchMove={(e) => {
        const start = swipe.current,
          track = pages.current;
        if (!start || !track || !section) return;
        const dx = e.touches[0].clientX - start.x,
          dy = e.touches[0].clientY - start.y;
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (Math.abs(dy) > Math.abs(dx)) return finishDrag();
        const next = sections[sections.indexOf(section) + (dx < 0 ? 1 : -1)];
        preview(next || null);
        track.style.setProperty('--drag', (next ? dx : dx * 0.15) + 'px');
      }}
      onTouchCancel={() => finishDrag()}
      onTouchEnd={(e) => {
        const start = swipe.current;
        swipe.current = null;
        if (!section || !start || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.6) return finishDrag();
        const next = sections[sections.indexOf(section) + (dx < 0 ? 1 : -1)];
        finishDrag(next);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        close();
      }}
    >
      <div className={section ? 'world-inner' : 'world-welcome'}>
        {!section && (
          <>
            <h2 aria-label="INFLIX World">
              <svg
                viewBox="0 0 40 26"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <g className="world-friend left">
                  <circle cx="7" cy="9" r="3.2" />
                  <path d="M2 22q0-5 6-5" />
                </g>
                <g className="world-friend right">
                  <circle cx="33" cy="9" r="3.2" />
                  <path d="M38 22q0-5-6-5" />
                </g>
                <circle cx="20" cy="7" r="4.2" />
                <path d="M12 23c0-9 16-9 16 0" />
              </svg>
              <span>INFLIX WORLD</span>
              Never Watch Alone.
            </h2>
            <p>Find people. Share shows. Watch together.</p>
            <div className="world-benefits">
              <span><UsersRound aria-hidden="true" />Same Interests</span>
              <span><Zap aria-hidden="true" />Real-time Watch</span>
              <span><Film aria-hidden="true" />Shared Moments</span>
            </div>
          </>
        )}
        <nav className="world-nav" aria-label="World sections">
          {(section ? sections : welcomeSections).map((item) => (
            <button
              key={item.name}
              type="button"
              aria-label={item.name}
              title={section ? item.name : undefined}
              aria-current={section === item ? 'page' : undefined}
              onClick={() => select(item)}
            >
              <item.icon aria-hidden="true" strokeWidth={1.7} />
              <span>{item.name}</span>
            </button>
          ))}
        </nav>
        {section && accountId && (
          <div className="world-pages" ref={pages}>
            <div className="world-preview">
              <WorldSpace
                cache={cache}
                key={section.name + accountId + reset}
                section={section.name}
                account={accountId}
                room={roomCode}
                description={section.description}
              />
            </div>
            {adjacent && (
              <div
                className="world-preview"
                inert
                style={
                  {
                    '--side': sections.indexOf(adjacent) > sections.indexOf(section) ? '100%' : '-100%',
                  } as React.CSSProperties
                }
              >
                <WorldSpace
                  key={adjacent.name}
                  cache={cache}
                  preview
                  section={adjacent.name}
                  account={accountId}
                  room={roomCode}
                  description={adjacent.description}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
