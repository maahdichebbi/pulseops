import type { Monitor } from '../api/types';
import { monitorState, type MonitorState } from '../utils/monitor';

const BADGE: Record<MonitorState, { cls: string; dot: string; label: string }> = {
  paused: { cls: 'badge-paused', dot: 'dot-paused', label: 'PAUSED' },
  up: { cls: 'badge-up', dot: 'dot-up', label: 'UP' },
  down: { cls: 'badge-down', dot: 'dot-down', label: 'DOWN' },
  pending: { cls: 'badge-degraded', dot: 'dot-degraded', label: 'PENDING' },
};

/** UP / DOWN / PAUSED / PENDING pill. `flash` plays the one-shot alert pulse. */
export function StatusBadge({
  monitor,
  flash = false,
  large = false,
}: {
  monitor: Pick<Monitor, 'enabled' | 'lastStatus'>;
  flash?: boolean;
  large?: boolean;
}) {
  const b = BADGE[monitorState(monitor)];
  return (
    <span className={`badge ${b.cls}${flash ? ' badge-flip-down' : ''}${large ? ' badge-lg' : ''}`}>
      <span className={`dot ${b.dot}`} />
      {b.label}
    </span>
  );
}
