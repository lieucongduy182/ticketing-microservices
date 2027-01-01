import { formatVnd } from '../../lib/format';
import { type LayoutSection, pressable, sectionBounds } from '../../lib/seat-map';

export function SectionView({
  section,
  color,
  selected,
  onToggle,
  onBack,
}: {
  section: LayoutSection;
  color: string;
  selected: string[];
  onToggle: (seatId: string) => void;
  onBack: () => void;
}) {
  const b = sectionBounds(section);
  // One label per row, left of the row's first seat.
  const rows = new Map<string, { x: number; y: number }>();
  for (const seat of section.seats) {
    const first = rows.get(seat.row);
    if (!first || seat.x < first.x) rows.set(seat.row, { x: seat.x, y: seat.y });
  }

  return (
    <div className="seatmap-section-view">
      <div className="seatmap-toolbar">
        <button type="button" onClick={onBack}>
          ← Back to overview
        </button>
        <span>
          <span className="seatmap-swatch" style={{ background: color }} /> {section.name} ·{' '}
          {formatVnd(section.priceVnd)}
        </span>
      </div>
      {section.seats.length === 0 ? (
        <p className="muted">No seats in this section.</p>
      ) : (
        <svg
          className="seatmap-svg"
          viewBox={`${b.x} ${b.y} ${b.width} ${b.height}`}
          role="group"
          aria-label={`${section.name} seats`}
        >
          {[...rows].map(([row, p]) => (
            <text
              key={row}
              className="seatmap-row-label"
              x={p.x - 13}
              y={p.y}
              textAnchor="end"
              dominantBaseline="central"
            >
              {row}
            </text>
          ))}
          {section.seats.map((seat) => {
            const isSelected = selected.includes(seat.id);
            return (
              <circle
                key={seat.id}
                className={`seat ${isSelected ? 'seat-selected' : 'seat-available'}`}
                data-testid="seat"
                cx={seat.x}
                cy={seat.y}
                r={7}
                aria-label={`Row ${seat.row} seat ${seat.number}`}
                aria-pressed={isSelected}
                {...pressable(() => onToggle(seat.id))}
              />
            );
          })}
        </svg>
      )}
    </div>
  );
}
