import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ApiRequestError, authApi, setToken } from '../api/client';

interface AuthFormProps {
  onAuthenticated: () => void;
}

export function AuthForm({ onAuthenticated }: AuthFormProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors([]);
    setSubmitting(true);

    try {
      if (mode === 'register') {
        await authApi.register(email, password);
      }
      const { token } = await authApi.login(email, password);
      setToken(token);
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors.map((f) => `${f.field}: ${f.message}`));
      } else {
        setError('Unable to reach the PulseOps API. Check that the backend is running.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin() {
    setError(null);
    setFieldErrors([]);
    setSubmitting(true);
    try {
      const { token } = await authApi.login('demo@pulseops.dev', 'DemoPassword1!');
      setToken(token);
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
      } else {
        setError('Unable to reach the PulseOps API. Check that the backend is running.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handlePasswordKey(e: KeyboardEvent<HTMLInputElement>) {
    setCapsLockOn(e.getModifierState('CapsLock'));
  }

  return (
    <div className="auth-shell">
      <svg
        className="auth-pulse-bg"
        viewBox="0 0 1200 240"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M0 130 H390 L425 130 L448 82 L474 176 L498 102 L516 130 H680 L710 130 L732 94 L754 162 L774 112 L790 130 H1200"
          fill="none"
          stroke="url(#authPulseGrad)"
          strokeWidth="2"
          strokeOpacity="0.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="auth-pulse-sweep"
          d="M0 130 H390 L425 130 L448 82 L474 176 L498 102 L516 130 H680 L710 130 L732 94 L754 162 L774 112 L790 130 H1200"
          fill="none"
          stroke="#34d399"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <defs>
          <linearGradient id="authPulseGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0" />
            <stop offset="35%" stopColor="#10b981" stopOpacity="0.45" />
            <stop offset="50%" stopColor="#34d399" stopOpacity="0.7" />
            <stop offset="65%" stopColor="#10b981" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
      <div className="auth-panel">
        <div className="auth-header-wrap">
          <div className="auth-header">
            <div className="brand">
              <span className="dot dot-up" />
              <strong>PulseOps</strong>
            </div>
            <span className="mono muted auth-tag">HTTP MONITORING</span>
          </div>
          <p className="auth-tagline muted">
            Uptime monitoring with live latency, incidents, and alerts
          </p>
        </div>

        <div className="card auth-card">
          <div className="auth-heading">
            <h1>{mode === 'login' ? 'Sign in' : 'Create your account'}</h1>
            <p className="muted">
              {mode === 'login'
                ? 'Enter your credentials to view live endpoint status.'
                : 'Register an account to start monitoring HTTP endpoints.'}
            </p>
          </div>

          <div className="tabs">
            <button
              type="button"
              className={mode === 'login' ? 'tab active' : 'tab'}
              onClick={() => { setMode('login'); setError(null); setFieldErrors([]); }}
            >
              Sign in
            </button>
            <button
              type="button"
              className={mode === 'register' ? 'tab active' : 'tab'}
              onClick={() => { setMode('register'); setError(null); setFieldErrors([]); }}
            >
              Create account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="stack">
            <label className="field">
              <span>Email address</span>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@domain.com"
              />
              {mode === 'register' && (
                <span className="field-hint">We'll email you when your sites go down</span>
              )}
            </label>

            <div className="field">
              <div className="field-label-row">
                <label htmlFor="auth-password">Password</label>
                {capsLockOn && (
                  <span className="caps-indicator" role="status">
                    ⇧ Caps Lock on
                  </span>
                )}
              </div>
              <div className="password-wrap">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={handlePasswordKey}
                  onKeyUp={handlePasswordKey}
                  onBlur={() => setCapsLockOn(false)}
                  placeholder={mode === 'login' ? 'Your password' : 'At least 8 characters'}
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
              {mode === 'register' && (
                <ul className="password-rules" aria-live="polite">
                  <li className={password.length >= 8 ? 'rule-ok' : 'rule-pending'}>
                    {password.length >= 8 ? '✓' : '·'} At least 8 characters
                  </li>
                  <li className={password.length <= 72 ? 'rule-ok' : 'rule-bad'}>
                    {password.length <= 72 ? '✓' : '✕'} Maximum 72 characters
                  </li>
                </ul>
              )}
            </div>

            {error && (
              <div className="alert-error">
                <div>{error}</div>
                {fieldErrors.map((fe) => (
                  <div key={fe} className="field-err mono">{fe}</div>
                ))}
              </div>
            )}

            <button type="submit" className="btn-primary auth-submit" disabled={submitting}>
              {submitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating account...'
                : mode === 'login'
                ? 'Sign in'
                : 'Create account'}
            </button>

            <div className="auth-divider">
              <span>or</span>
            </div>

            <button
              type="button"
              className="btn-ghost auth-demo-btn"
              disabled={submitting}
              onClick={handleDemoLogin}
            >
              <span className="dot dot-up" />
              Explore live demo account
            </button>
          </form>
        </div>

        <div className="auth-footer mono muted">
          <span>JWT auth · 60m session · Rate-limited</span>
        </div>
      </div>
    </div>
  );
}
