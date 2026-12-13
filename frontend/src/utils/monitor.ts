import type { Monitor } from '../api/types';

export type MonitorState = 'paused' | 'up' | 'down' | 'pending';

export function monitorState(m: Pick<Monitor, 'enabled' | 'lastStatus'>): MonitorState {
  if (!m.enabled) return 'paused';
  if (m.lastStatus === 'UP') return 'up';
  if (m.lastStatus === 'DOWN') return 'down';
  return 'pending';
}
