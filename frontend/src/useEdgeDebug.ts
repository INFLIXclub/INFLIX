import { useEffect } from 'react';

export function useEdgeDebug() {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const doc = document.scrollingElement as HTMLElement | null;

      const mode =
        ['standalone', 'fullscreen', 'minimal-ui', 'browser'].find((m) =>
          window.matchMedia(`(display-mode: ${m})`).matches
        ) || '?';

      const lines: string[] = [
        `lock class: ${document.documentElement.classList.contains('inflix-lock')}`,
        `display-mode: ${mode}`,
        `window: ${window.innerWidth}x${window.innerHeight}`,
        `doc h: ${doc?.scrollHeight}/${doc?.clientHeight}`,
        `doc w: ${doc?.scrollWidth}/${doc?.clientWidth}`,
        '--- at right edge ---',
      ];

      document
        .elementsFromPoint(window.innerWidth - 3, window.innerHeight / 2)
        .slice(0, 6)
        .forEach((element) => {
          const el = element as HTMLElement;
          const style = window.getComputedStyle(el);
          lines.push(
            `${el.tagName}.${String(el.className).slice(0, 28)} ov:${style.overflowY} pos:${style.position}`
          );
        });

      lines.push('--- scrollable elements ---');

      document.querySelectorAll<HTMLElement>('*').forEach((el) => {
        const style = window.getComputedStyle(el);

        if (
          el.scrollHeight > el.clientHeight + 1 &&
          style.overflowY !== 'visible' &&
          style.overflowY !== 'hidden'
        ) {
          lines.push(
            `${el.tagName}.${String(el.className).slice(0, 28)} ${el.scrollHeight}/${el.clientHeight}`
          );
        }
      });

      const panel = document.createElement('pre');
      panel.id = 'edge-debug';
      panel.textContent = lines.join('\n');
      panel.style.cssText =
        'position:fixed;left:0;right:0;top:90px;z-index:99999;background:#050;color:#fff;font:11px/1.35 monospace;padding:8px;white-space:pre-wrap;pointer-events:none;max-height:70vh;overflow:auto;margin:0';

      document.body.appendChild(panel);
    }, 700);

    return () => {
      window.clearTimeout(timer);
      document.getElementById('edge-debug')?.remove();
    };
  }, []);
}
