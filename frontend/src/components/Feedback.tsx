import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X, type LucideIcon } from 'lucide-react';
import { FeedbackContext, type ConfirmOptions, type FeedbackApi, type ToastTone } from './feedback-context';

interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

const MAX_TOASTS = 4;
const TOAST_MS: Record<ToastTone, number> = { success: 4500, info: 4500, error: 7000 };
const TOAST_ICON: Record<ToastTone, LucideIcon> = { success: CircleCheck, info: Info, error: CircleAlert };

/**
 * Provides app-wide toasts and a promise-based confirm dialog:
 *
 *   const { toast, confirm } = useFeedback();
 *   if (await confirm({ title: 'Delete?', message: '…', danger: true })) { … }
 *   toast('Deleted', 'success');
 */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((all) => all.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      const id = nextId.current++;
      setToasts((all) => [...all, { id, message, tone }].slice(-MAX_TOASTS));
      window.setTimeout(() => dismiss(id), TOAST_MS[tone]);
    },
    [dismiss]
  );

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setPending({ options, resolve });
      }),
    []
  );

  const api = useMemo<FeedbackApi>(() => ({ toast, confirm }), [toast, confirm]);

  function settle(confirmed: boolean) {
    pending?.resolve(confirmed);
    setPending(null);
  }

  return (
    <FeedbackContext.Provider value={api}>
      {children}

      <div className="toast-region" aria-label="Notifications">
        {toasts.map((t) => {
          const Icon = TOAST_ICON[t.tone];
          return (
          <div
            key={t.id}
            className={`toast toast-${t.tone}`}
            role={t.tone === 'error' ? 'alert' : 'status'}
          >
            <Icon size={18} className="toast-icon" aria-hidden="true" />
            <span className="toast-message">{t.message}</span>
            <button
              type="button"
              className="toast-close"
              aria-label="Dismiss notification"
              onClick={() => dismiss(t.id)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          );
        })}
      </div>

      {pending && <ConfirmDialog options={pending.options} onSettle={settle} />}
    </FeedbackContext.Provider>
  );
}

function ConfirmDialog({
  options,
  onSettle,
}: {
  options: ConfirmOptions;
  onSettle: (confirmed: boolean) => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Focus the safe choice; give focus back to whatever opened the dialog afterwards.
    const opener = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onSettle(false);
    } else if (e.key === 'Tab') {
      // Two buttons: keep focus inside the dialog.
      e.preventDefault();
      const next = document.activeElement === cancelRef.current ? confirmRef : cancelRef;
      next.current?.focus();
    }
  }

  return (
    <div className="modal-backdrop" onClick={() => onSettle(false)}>
      <div
        className="modal-card confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <h2 id="confirm-title" className="confirm-title">{options.title}</h2>
        <p id="confirm-message" className="confirm-message">{options.message}</p>
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="btn-ghost" onClick={() => onSettle(false)}>
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={options.danger ? 'btn-danger btn-danger-solid' : 'btn-primary'}
            onClick={() => onSettle(true)}
          >
            {options.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
}
