import type { ReactNode } from 'react';
import { formatVnd } from '../../lib/format';
import type { LayoutSeat } from '../../lib/seat-map';

export type SelectedSeat = LayoutSeat & { code: string; priceVnd: string | null };

export function SelectionPanel({
  seats,
  error,
  holdLabel,
  holdDisabled,
  onHold,
  children,
}: {
  seats: SelectedSeat[];
  error: string | null;
  holdLabel: string;
  holdDisabled: boolean;
  onHold: () => void;
  children?: ReactNode;
}) {
  // Unpriced (draft) seats add nothing; money stays BigInt until formatted.
  const total = seats.reduce((sum, s) => sum + BigInt(s.priceVnd ?? 0), 0n);
  return (
    <aside className="seatmap-panel" role="region" aria-label="Your selection">
      <h2>Your selection</h2>
      {seats.length === 0 ? (
        <p className="muted">Pick a section, then choose your seats.</p>
      ) : (
        <ul>
          {seats.map((s) => (
            <li key={s.id}>
              <span>{`${s.code} · ${s.row}${s.number}`}</span>
              <span>{formatVnd(s.priceVnd)}</span>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="seatmap-total">
        <span>Total</span>
        <strong data-testid="total">{formatVnd(total.toString())}</strong>
      </p>
      <button type="button" disabled={holdDisabled} onClick={onHold}>
        {holdLabel}
      </button>
      {children}
    </aside>
  );
}
