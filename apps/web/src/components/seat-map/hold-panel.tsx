import { formatCountdown } from '../../lib/holds';

export function HoldPanel({
  remaining,
  active,
  expired,
  notice,
  busy,
  onRelease,
}: {
  remaining: number;
  active: boolean;
  expired: boolean;
  notice: string | null;
  busy: boolean;
  onRelease: () => void;
}) {
  return (
    <>
      {(active || expired) && (
        <p className="seatmap-hold">
          <span>Held for</span>
          <strong data-testid="countdown">{formatCountdown(remaining)}</strong>
        </p>
      )}
      {(expired || notice) && <p role="status">{expired ? 'Hold expired' : notice}</p>}
      {active && (
        <button type="button" onClick={onRelease} disabled={busy}>
          Release
        </button>
      )}
    </>
  );
}
