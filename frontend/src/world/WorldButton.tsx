import type { Ref } from 'react';
import './WorldButton.css';

export default function WorldButton({ open, onClick, ref }: {
  open: boolean;
  onClick: () => void;
  ref: Ref<HTMLButtonElement>;
}) {
  return (
    <button className="world-button" ref={ref} type="button" aria-label="INFLIX World"
      title={open ? 'Close World' : 'INFLIX World'} aria-pressed={open} onClick={onClick}>
      <svg viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" aria-hidden="true">
        <g transform="rotate(-18 20 20)">
          <circle cx="20" cy="20" r="12" />
          <ellipse cx="20" cy="20" rx="5.4" ry="12" />
          <path d="M8 20h24M10 13.5q10 4 20 0M10 26.5q10-4 20 0" />
        </g>
        <path stroke="var(--rm-red)" strokeWidth="2.1"
          d="M31 10c12-3 7 5-8 13S-6 33 8.5 21" />
      </svg>
    </button>
  );
}
