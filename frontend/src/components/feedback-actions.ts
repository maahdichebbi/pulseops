import { ApiRequestError, monitorsApi } from '../api/client';
import type { Monitor } from '../api/types';
import { humanizeCheckError } from '../utils/format';
import type { FeedbackApi, ToastTone } from './feedback-context';

type ToastFn = (message: string, tone?: ToastTone) => void;

/**
 * Toast for a failed user action. 409 (a check is already running) is expected
 * concurrency, not an error, so it is shown as info.
 */
export function toastActionError(toast: ToastFn, err: unknown, fallback: string): void {
  const unreachable =
    !(err instanceof ApiRequestError) || [502, 503, 504].includes(err.status);
  if (!unreachable && err instanceof ApiRequestError) {
    toast(err.message, err.status === 409 ? 'info' : 'error');
  } else {
    toast(`${fallback} The PulseOps API is unreachable.`, 'error');
  }
}

/**
 * Runs an on-demand check and reports its outcome, e.g. "GitHub API is UP · 142 ms".
 * For DOWN it fetches the newest result, so the reason belongs to this check.
 *
 * @returns true if the check ran (whatever its outcome)
 */
export async function checkNowWithFeedback(
  monitor: Pick<Monitor, 'id' | 'name'>,
  toast: ToastFn
): Promise<boolean> {
  try {
    const checked = await monitorsApi.checkNow(monitor.id);
    if (checked.lastStatus === 'UP') {
      toast(`${checked.name} is UP · ${checked.lastResponseMs ?? '—'} ms`, 'success');
    } else {
      const latest = (await monitorsApi.results(monitor.id, 0, 1)).content[0];
      toast(`${checked.name} is DOWN · ${humanizeCheckError(latest?.errorDetail)}`, 'error');
    }
    return true;
  } catch (err) {
    toastActionError(toast, err, 'Check failed.');
    return false;
  }
}

/** Pauses or resumes a monitor and toasts the outcome. @returns true on success */
export async function toggleMonitorWithFeedback(
  monitor: Pick<Monitor, 'id' | 'name' | 'enabled'>,
  toast: ToastFn
): Promise<boolean> {
  try {
    if (monitor.enabled) {
      await monitorsApi.pause(monitor.id);
      toast(`Paused ${monitor.name}`, 'info');
    } else {
      await monitorsApi.resume(monitor.id);
      toast(`Resumed ${monitor.name}. Checking now.`, 'success');
    }
    return true;
  } catch (err) {
    toastActionError(toast, err, 'Could not update monitor state.');
    return false;
  }
}

/**
 * Asks for confirmation, deletes the monitor and toasts the outcome.
 * @returns true only if the monitor was actually deleted
 */
export async function deleteMonitorWithFeedback(
  monitor: Pick<Monitor, 'id' | 'name'>,
  { toast, confirm }: Pick<FeedbackApi, 'toast' | 'confirm'>
): Promise<boolean> {
  const confirmed = await confirm({
    title: `Delete ${monitor.name}?`,
    message: 'This permanently removes the monitor with its check history and incidents.',
    confirmLabel: 'Delete monitor',
    danger: true,
  });
  if (!confirmed) return false;
  try {
    await monitorsApi.remove(monitor.id);
    toast(`Deleted ${monitor.name}`, 'info');
    return true;
  } catch (err) {
    toastActionError(toast, err, 'Could not delete monitor.');
    return false;
  }
}
