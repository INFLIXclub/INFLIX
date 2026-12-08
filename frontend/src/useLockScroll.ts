import { useEffect } from 'react';

const MOBILE = '(max-width: 700px)';
const INSTALLED =
  '(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)';

function isInstalled() {
  return (
    window.matchMedia(INSTALLED).matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** Locks the page (no scroll, no bar, no movement) on mobile + installed app only. */
export function useLockScroll(installedOnly = true) {
  useEffect(() => {
    const html = document.documentElement;
    const mq = window.matchMedia(MOBILE);

    // Stops any drag on the page itself; taps and clicks still work
    const block = (e: TouchEvent) => e.preventDefault();

    const lock = () => {
      html.classList.add('inflix-lock');
      window.scrollTo(0, 0);
      document.addEventListener('touchmove', block, { passive: false });
    };

    const unlock = () => {
      html.classList.remove('inflix-lock');
      document.removeEventListener('touchmove', block);
    };

    const update = () => (mq.matches && (!installedOnly || isInstalled()) ? lock() : unlock());

    update();
    mq.addEventListener('change', update);

    return () => {
      mq.removeEventListener('change', update);
      unlock();
    };
  }, [installedOnly]);
}