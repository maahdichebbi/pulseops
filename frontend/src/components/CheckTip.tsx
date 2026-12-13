import type { CheckResult } from '../api/types';
import { formatAgo, humanizeCheckError } from '../utils/format';

/** Tooltip body describing one check result. */
export function CheckTip({ check, monitorName }: { check: CheckResult; monitorName?: string }) {
  const up = check.success;
  return (
    <div className="tip-body">
      {monitorName && <div className="tip-title">{monitorName}</div>}
      <div className="tip-row">
        <span className={`dot ${up ? 'dot-up' : 'dot-down'}`} />
        <strong className={up ? 'text-up' : 'text-down'}>{up ? 'UP' : 'DOWN'}</strong>
        <span className="mono muted">
          {check.statusCode != null ? `HTTP ${check.statusCode}` : 'No response'}
          {check.latencyMs != null ? ` · ${check.latencyMs} ms` : ''}
        </span>
      </div>
      {!up && <div className="tip-error">{humanizeCheckError(check.errorDetail)}</div>}
      <div className="tip-meta mono">
        {new Date(check.checkedAt).toLocaleTimeString()} · {formatAgo(check.checkedAt)}
      </div>
    </div>
  );
}
