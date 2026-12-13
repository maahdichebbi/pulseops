import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { ApiRequestError, monitorsApi } from '../api/client';
import type { Monitor } from '../api/types';
import { useFeedback } from './feedback-context';

interface MonitorFormModalProps {
  /** The monitor to edit, or null to create a new one. */
  monitor: Monitor | null;
  onClose: () => void;
  /** Called after a successful save, before the modal closes. */
  onSaved: () => Promise<void> | void;
}

/**
 * Add / edit monitor dialog, shared by the dashboard and the detail page.
 * Mounted fresh on every open, so its form state starts from `monitor` each time.
 */
export function MonitorFormModal({ monitor, onClose, onSaved }: MonitorFormModalProps) {
  const { toast } = useFeedback();
  const [name, setName] = useState(monitor?.name ?? '');
  const [url, setUrl] = useState(monitor?.url ?? '');
  const [intervalMinutes, setIntervalMinutes] = useState(monitor?.intervalMinutes ?? 5);
  const [timeoutSeconds, setTimeoutSeconds] = useState(monitor?.timeoutSeconds ?? 10);
  const [failureThreshold, setFailureThreshold] = useState(monitor?.failureThreshold ?? 3);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);

  useEffect(() => {
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) onClose();
    }
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose, submitting]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors([]);
    setSubmitting(true);
    try {
      const payload = { name, url, intervalMinutes, timeoutSeconds, failureThreshold };
      if (monitor) {
        await monitorsApi.update(monitor.id, payload);
        toast(`Saved changes to ${name}`, 'success');
      } else {
        await monitorsApi.create(payload);
        toast(`Now monitoring ${name}. First check within a few seconds.`, 'success');
      }
      await onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors.map((f) => `${f.field}: ${f.message}`));
      } else {
        setError('Could not reach the PulseOps API to save this monitor.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={() => !submitting && onClose()}>
      <div
        className="modal-card stack"
        role="dialog"
        aria-modal="true"
        aria-labelledby="monitor-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="monitor-modal-title">{monitor ? 'Edit monitor' : 'Add site to monitor'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSave} className="stack">
          <label className="field">
            <span>Site name</span>
            <input
              type="text"
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </label>

          <label className="field">
            <span>HTTPS or HTTP URL</span>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-describedby="monitor-url-hint"
            />
            <small id="monitor-url-hint" className="field-hint">
              Full address including https://, e.g. your homepage or a /health endpoint.
            </small>
          </label>

          <div className="form-row-3">
            <label className="field">
              <span>Interval (min)</span>
              <input
                type="number"
                min={1}
                max={60}
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Timeout (sec)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
              />
            </label>
            <label className="field">
              <span>Failure threshold</span>
              <input
                type="number"
                min={1}
                max={10}
                value={failureThreshold}
                onChange={(e) => setFailureThreshold(Number(e.target.value))}
              />
            </label>
          </div>

          {error && (
            <div className="alert-error">
              <div>{error}</div>
              {fieldErrors.map((fe) => (
                <div key={fe} className="field-err mono">
                  {fe}
                </div>
              ))}
            </div>
          )}

          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? 'Saving...' : monitor ? 'Save changes' : 'Start monitoring'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
