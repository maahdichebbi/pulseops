import { createContext, useContext } from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  /** Styles the confirm button as destructive. */
  danger?: boolean;
}

export interface FeedbackApi {
  /** Shows a transient notification in the corner. */
  toast: (message: string, tone?: ToastTone) => void;
  /** Opens a styled confirm dialog; resolves true only if the user confirms. */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export const FeedbackContext = createContext<FeedbackApi | null>(null);

export function useFeedback(): FeedbackApi {
  const api = useContext(FeedbackContext);
  if (!api) {
    throw new Error('useFeedback must be used inside <FeedbackProvider>');
  }
  return api;
}
