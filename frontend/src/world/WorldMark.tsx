// A tilted glass globe with the same orbit as the room's World control.
export default function WorldMark() {
  return (
    <svg className="world-mark" viewBox="0 0 160 122" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="world-glass" cx=".29" cy=".14" r=".92">
          <stop stopColor="#949aa5" />
          <stop offset=".34" stopColor="#474b55" />
          <stop offset=".7" stopColor="#191b22" />
          <stop offset=".93" stopColor="#101116" />
          <stop offset="1" stopColor="#393a41" />
        </radialGradient>
        <linearGradient id="world-meridian" x2=".5" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".5" stopColor="#d1d3db" stopOpacity=".74" />
          <stop offset="1" stopColor="#92959f" stopOpacity=".25" />
        </linearGradient>
        <linearGradient id="world-orbit" x2="1" y2="0">
          <stop stopColor="#ae142c" />
          <stop offset=".58" stopColor="#ff3854" />
          <stop offset="1" stopColor="#ff7c88" />
        </linearGradient>
      </defs>
      <g transform="rotate(-21 80 61)">
        <path d="M8 61a72 15 0 0 1 144 0" stroke="#bf3949" strokeOpacity=".65" />
        <circle cx="80" cy="61" r="46" fill="url(#world-glass)" stroke="url(#world-meridian)" />
        <g stroke="url(#world-meridian)" strokeWidth="1.25">
          <ellipse cx="80" cy="61" rx="18" ry="46" />
          <ellipse cx="80" cy="61" rx="35" ry="46" />
          <path d="M34 61q46 11 92 0M38 42q42 10 84 0M38 80q42 11 84 0M51 25q29 7 58 0M51 97q29 6 58 0" />
        </g>
        <path d="M8 61a72 15 0 0 0 144 0" stroke="url(#world-orbit)" strokeWidth="2.7" strokeLinecap="round" />
        <circle cx="134" cy="71" r="3.6" fill="#ff425a" />
      </g>
    </svg>
  );
}
