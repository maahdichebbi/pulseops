/** "4m 12s", "2h 05m", "3d 4h": compact, for incident durations. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  if (min < 60) return `${min}m ${String(totalSec % 60).padStart(2, '0')}s`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${String(min % 60).padStart(2, '0')}m`;
  const days = Math.floor(hr / 24);
  return `${days}d ${hr % 24}h`;
}

/** "just now", "42s ago", "3m ago", "2h ago", "5d ago". */
export function formatAgo(from: Date | string, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(from).getTime()) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

/**
 * Turns a raw check error (as stored by the backend's HttpCheckExecutor) into a short,
 * human sentence. The raw text stays available for tooltips.
 */
export function humanizeCheckError(raw: string | null | undefined): string {
  if (!raw) return 'Unknown error';
  const e = raw.trim();

  if (/^HTTP \d{3}$/.test(e)) return e;
  if (/^Timed out after/.test(e)) return e.replace(/\s*\(.*\)$/, '');
  if (/HttpConnectTimeoutException/.test(e)) return 'Connection timed out';
  if (/HttpTimeoutException/.test(e)) return 'Response timed out';
  if (/ConnectException/.test(e)) return 'Connection refused';
  if (/Unable to resolve host|UnknownHostException|No IP addresses/.test(e)) return 'DNS lookup failed';
  if (/prohibited IP address/.test(e)) return 'Blocked: resolves to a private address';
  if (/SSL|TLS|certificate/i.test(e)) return 'TLS/SSL handshake failed';
  if (/Redirect loop/.test(e)) return 'Redirect loop';
  if (/Too many redirects|Exceeded redirect limit/.test(e)) return 'Too many redirects';
  if (/Redirect with no Location/.test(e)) return 'Broken redirect (no Location header)';

  // Fallback: drop a leading "SomeJavaException: " and keep the message.
  return e.replace(/^SSRF:\s*/, 'Blocked: ').replace(/^[A-Za-z.]+Exception:\s*/, '') || 'Unknown error';
}
