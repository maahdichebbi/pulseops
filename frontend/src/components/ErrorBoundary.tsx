import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * What to show instead of a crashed subtree. Omit for the full-page fallback;
   * pass `null` for an optional widget (e.g. the globe) that can simply disappear.
   */
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  failed: boolean;
}

/**
 * Catches render errors below it, so one broken widget doesn't blank the whole app.
 * (Error boundaries must be class components; React has no hook equivalent.)
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('PulseOps UI error:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;

    return (
      <div className="crash-screen" role="alert">
        <div className="crash-card">
          <div className="empty-state-icon crash-icon" aria-hidden="true">
            <TriangleAlert size={22} />
          </div>
          <h1>Something went wrong</h1>
          <p className="muted">
            The page hit an unexpected error. Your monitors keep running on the server; reloading
            usually fixes this.
          </p>
          <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
            <RotateCw size={14} aria-hidden="true" />
            Reload PulseOps
          </button>
        </div>
      </div>
    );
  }
}
