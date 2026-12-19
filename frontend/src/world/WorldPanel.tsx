import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Compass, Inbox, Layers, MessageCircle, UserRound } from 'lucide-react';
import WorldMark from './WorldMark';
import './WorldPanel.css';

const sections = [
  { name: 'Discovery', icon: Compass, description: 'Find people who want to watch the same movies and series as you.' },
  { name: 'Requests', icon: Inbox, description: 'Review invitations you’ve received and follow requests you’ve sent.' },
  { name: 'My Posts', icon: Layers, description: 'Invite someone to watch with you. Each invitation lasts 24 hours.' },
  { name: 'Connections', icon: MessageCircle, description: 'Chat privately with accepted partners and plan a time to watch.' },
  { name: 'My Profile', icon: UserRound, description: 'Share your favourite films, languages and watching preferences.' },
] as const;

type Section = typeof sections[number];
type Props = {
  accountId?: string;
  authOpen: boolean;
  signIn: () => void;
  close: () => void;
};

export default function WorldPanel({ accountId, authOpen, signIn, close }: Props) {
  const [section, setSection] = useState<Section | null>(null);
  const pending = useRef<Section | null>(null);
  const surface = useRef<HTMLElement>(null);

  useEffect(() => {
    if (authOpen) return;
    if (pending.current || !accountId) setSection(accountId ? pending.current : null);
    pending.current = null;
    surface.current?.focus({ preventScroll: true });
  }, [accountId, authOpen]);

  function select(next: Section) {
    if (accountId) setSection(next);
    else {
      pending.current = next;
      signIn();
    }
  }

  return (
    <section className="world-panel" ref={surface} aria-label="INFLIX World" tabIndex={-1}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        close();
      }}>
      <div className={section ? 'world-inner' : 'world-welcome'}>
        {!section && (
          <>
            <WorldMark />
            <h2>INFLIX World</h2>
            <p>Find people who share your taste. Watch together.</p>
          </>
        )}
        <nav className="world-nav" aria-label="World sections">
          {sections.map(item => (
            <button key={item.name} type="button" aria-label={item.name} title={section ? item.name : undefined}
              aria-current={section === item ? 'page' : undefined}
              onClick={() => select(item)}>
              <item.icon aria-hidden="true" strokeWidth={1.7} />
              <span>{item.name}</span>
            </button>
          ))}
        </nav>
        {section && (
          <div className="world-preview" aria-live="polite">
            <section.icon aria-hidden="true" size={28} strokeWidth={1.5} />
            <h2>{section.name}</h2>
            <p>{section.description}</p>
            <small>Coming soon</small>
            <button type="button" onClick={() => setSection(null)}>
              <ArrowLeft size={16} aria-hidden="true" />Back to World
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
