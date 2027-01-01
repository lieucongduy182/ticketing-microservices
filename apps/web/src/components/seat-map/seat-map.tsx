'use client';

import { useMemo, useState } from 'react';
import { type EventLayout, SEAT_CAP, tierColors, toggleSeat } from '../../lib/seat-map';
import { Legend } from './legend';
import { Overview } from './overview';
import { SectionView } from './section-view';
import { type SelectedSeat, SelectionPanel } from './selection-panel';

export function SeatMap({ layout, max = SEAT_CAP }: { layout: EventLayout; max?: number }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [capReached, setCapReached] = useState(false);

  const colors = useMemo(() => tierColors(layout.sections), [layout.sections]);
  const seatsById = useMemo(
    () =>
      new Map(
        layout.sections.flatMap((section) =>
          section.seats.map(
            (seat) =>
              [seat.id, { ...seat, code: section.code, priceVnd: section.priceVnd }] as const,
          ),
        ),
      ),
    [layout.sections],
  );
  const active = layout.sections.find((s) => s.id === activeId);

  const show = (sectionId: string | null) => {
    setActiveId(sectionId);
    setCapReached(false);
  };

  const toggle = (seatId: string) => {
    const result = toggleSeat(selected, seatId, max);
    setSelected(result.selected);
    setCapReached(result.error === 'MAX_REACHED');
  };

  const selectedSeats: SelectedSeat[] = selected.flatMap((id) => seatsById.get(id) ?? []);
  if (!layout.venue) return <p className="muted">The seat map is not available for this event.</p>;

  return (
    <div className="seatmap">
      <div className="seatmap-stage">
        {active ? (
          <SectionView
            section={active}
            color={colors.get(active.id)!}
            selected={selected}
            onToggle={toggle}
            onBack={() => show(null)}
          />
        ) : (
          <Overview venue={layout.venue} sections={layout.sections} colors={colors} onOpen={show} />
        )}
        <Legend />
      </div>
      <SelectionPanel
        seats={selectedSeats}
        error={capReached ? `You can select up to ${max} seats` : null}
      />
    </div>
  );
}
