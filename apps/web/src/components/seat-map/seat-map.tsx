'use client';

import { useMemo, useState } from 'react';
import { seatState } from '../../lib/holds';
import { type EventLayout, SEAT_CAP, tierColors, toggleSeat } from '../../lib/seat-map';
import { Legend } from './legend';
import { Overview } from './overview';
import { HoldPanel } from './hold-panel';
import { SectionView } from './section-view';
import { type SelectedSeat, SelectionPanel } from './selection-panel';
import { useHolds } from './use-holds';

export function SeatMap({
  eventId,
  layout,
  max = SEAT_CAP,
}: {
  eventId: string;
  layout: EventLayout;
  max?: number;
}) {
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
  const labels = useMemo(
    () => new Map([...seatsById].map(([id, s]) => [id, `${s.code} · ${s.row}${s.number}`])),
    [seatsById],
  );
  const holds = useHolds({ eventId, labels, selected, setSelected });
  const active = layout.sections.find((s) => s.id === activeId);

  const show = (sectionId: string | null) => {
    setActiveId(sectionId);
    setCapReached(false);
    if (sectionId) void holds.reload();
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
            stateOf={(id) => seatState(id, holds.availability, holds.myHold)}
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
        error={capReached ? `You can select up to ${max} seats` : holds.error}
        holdLabel={holds.myHold ? 'Update hold' : 'Hold seats'}
        holdDisabled={selected.length === 0 || holds.busy}
        onHold={holds.hold}
      >
        <HoldPanel
          remaining={holds.remaining}
          active={holds.myHold !== null}
          expired={holds.expired}
          notice={holds.notice}
          busy={holds.busy}
          onRelease={holds.release}
        />
      </SelectionPanel>
    </div>
  );
}
