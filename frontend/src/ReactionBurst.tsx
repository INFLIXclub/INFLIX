import { useEffect, useState, type CSSProperties } from 'react';
import emojis from '../../backend/src/reactions.json';
import { socket } from './lib';

export const quickReactions = emojis.slice(0, 6);
export const extraReactions = emojis.slice(6);

type Reaction = { id: string; personId: string; name: string; emoji: string };

// The event ID seeds the wave so every viewer gets the same paths at any player size.
function particles(id: string) {
  const seed = parseInt(id.slice(0, 6), 16) || 0;
  return Array.from({ length: 18 }, (_, i) => {
    const n = (i * 7 + seed) % 18;
    const depth = ((n * 11 + seed) % 17) / 16;
    return {
      left: (5 + i * 90 / 17) + '%',
      '--drift': ((n % 7) - 3) * 0.65 + 'cqw',
      '--rise': -(16 + depth * 31) + 'cqh',
      '--spin': (n % 9 - 4) * 7 + 'deg',
      fontSize: 'clamp(15px, ' + (2.4 + depth * 2.4) + 'cqw, ' + (24 + depth * 24) + 'px)',
      animationDelay: (n * 37) + 'ms',
    } as CSSProperties;
  });
}

type Wave = Reaction & { styles: CSSProperties[] };

export default function ReactionLayer({ fullscreen = false }: { fullscreen?: boolean }) {
  const [waves, setWaves] = useState<Wave[]>([]);
  useEffect(() => {
    const seen = new Set<string>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const receive = (event: Reaction) => {
      if (seen.has(event.id)) return;
      seen.add(event.id);
      if (seen.size > 128) seen.delete(seen.values().next().value!);
      const sender = event.personId ?? event.name;
      const wave = { ...event, personId: sender, styles: particles(event.id) };
      setWaves(previous => [...previous.filter(w => w.personId !== sender), wave].slice(-5));
      clearTimeout(timers.get(sender));
      timers.set(sender, setTimeout(() => {
        setWaves(previous => previous.filter(w => w.id !== event.id));
        timers.delete(sender);
      }, 2600));
    };
    socket.on('reaction', receive);
    return () => {
      socket.off('reaction', receive);
      timers.forEach(clearTimeout);
    };
  }, []);

  return (
    <div className={fullscreen ? 'fs-reactions' : 'floating-reactions'} aria-live="polite">
      {waves.map(wave => (
        <span key={wave.id} data-reaction-id={wave.id}>
          {wave.styles.map((style, i) => (
            <i aria-hidden="true" key={i} style={style}>{wave.emoji}</i>
          ))}
          <small>{wave.emoji} {wave.name}</small>
        </span>
      ))}
    </div>
  );
}
