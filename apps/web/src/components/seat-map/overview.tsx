import { formatVnd } from '../../lib/format';
import { type EventLayout, type LayoutSection, pressable, sectionBounds } from '../../lib/seat-map';

export function Overview({
  venue,
  sections,
  colors,
  onOpen,
}: {
  venue: NonNullable<EventLayout['venue']>;
  sections: LayoutSection[];
  colors: Map<string, string>;
  onOpen: (sectionId: string) => void;
}) {
  return (
    <svg
      className="seatmap-svg"
      viewBox={`0 0 ${venue.width} ${venue.height}`}
      role="group"
      aria-label={`${venue.name} sections`}
    >
      {/* Venues carry no stage position yet; the demo arena's stage is below its 1xx block. */}
      <g className="seatmap-stage-bar" aria-hidden="true">
        <rect
          x={venue.width * 0.25}
          y={venue.height - 110}
          width={venue.width * 0.5}
          height={50}
          rx={8}
        />
        <text
          x={venue.width / 2}
          y={venue.height - 85}
          textAnchor="middle"
          dominantBaseline="central"
        >
          STAGE
        </text>
      </g>
      {sections.map((s) => {
        const label = `${s.code} · ${formatVnd(s.priceVnd)}`;
        const b = s.seats.length > 0 ? sectionBounds(s, 0) : null;
        return (
          <g
            key={s.id}
            className="seatmap-section"
            data-testid="section"
            aria-label={`Section ${label}`}
            {...pressable(() => onOpen(s.id))}
          >
            <title>{label}</title>
            <path d={s.svgPath} fill={colors.get(s.id)} />
            {b && (
              <text
                x={b.x + b.width / 2}
                y={b.y + b.height / 2}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {s.code}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
