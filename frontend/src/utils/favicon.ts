export type FaviconState = 'ok' | 'down' | 'stale';

const DEFAULT_HREF = '/favicon.svg';

const COLORS: Record<Exclude<FaviconState, 'ok'>, { line: string; dot: string }> = {
  down: { line: '#EF4444', dot: '#F87171' },
  stale: { line: '#64748B', dot: '#94A3B8' },
};

/** Same artwork as public/favicon.svg, with the pulse recolored. */
function svgFor(line: string, dot: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
<rect width="64" height="64" rx="14" fill="#0B0F14"/>
<rect x="2" y="2" width="60" height="60" rx="12" stroke="#1E293B" stroke-width="2"/>
<path d="M10 34H20L26 18L34 46L41 26L45 34H54" stroke="${line}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="54" cy="34" r="3.5" fill="${dot}"/>
</svg>`;
}

/** Recolors the tab icon so status is visible even when the tab is in the background. */
export function setFavicon(state: FaviconState): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  if (state === 'ok') {
    link.href = DEFAULT_HREF;
    return;
  }
  const { line, dot } = COLORS[state];
  link.href = `data:image/svg+xml,${encodeURIComponent(svgFor(line, dot))}`;
}
