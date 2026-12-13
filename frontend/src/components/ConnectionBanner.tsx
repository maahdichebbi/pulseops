import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { formatAgo } from '../utils/format';

interface ConnectionBannerProps {
  lastSyncedAt: Date | null;
  retrying: boolean;
  onRetry: () => void;
}

/**
 * Shown when the dashboard can no longer reach the API. A monitoring UI must never
 * present old data as live, so this states plainly how stale the numbers are.
 * Owns its 1s timer so the "updated Xs ago" text ticks without re-rendering the app.
 */
export function ConnectionBanner({ lastSyncedAt, retrying, onRetry }: ConnectionBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className="connection-banner" role="alert">
      <WifiOff size={18} className="connection-banner-icon" aria-hidden="true" />
      <div className="connection-banner-text">
        <strong>Connection to PulseOps lost.</strong>{' '}
        <span className="muted">
          {lastSyncedAt
            ? `Showing data from ${formatAgo(lastSyncedAt, nowMs)}. Statuses may be out of date.`
            : 'No data could be loaded yet.'}{' '}
          Retrying every 15s.
        </span>
      </div>
      <button type="button" className="btn-ghost" disabled={retrying} onClick={onRetry}>
        <RefreshCw size={14} className={retrying ? 'spinning' : undefined} aria-hidden="true" />
        {retrying ? 'Retrying...' : 'Retry now'}
      </button>
    </div>
  );
}
