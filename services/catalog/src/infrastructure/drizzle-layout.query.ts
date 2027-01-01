import { asc, eq } from 'drizzle-orm';
import type { EventLayoutView, LayoutQuery, LayoutSectionView } from '../application/ports.js';
import { eventPrices, events, seats, sections, venues, type CatalogDb } from './db/schema.js';

export class DrizzleLayoutQuery implements LayoutQuery {
  constructor(private readonly db: CatalogDb) {}

  async getLayout(eventId: string): Promise<EventLayoutView | null> {
    const [head] = await this.db
      .select({ event: events, venue: venues })
      .from(events)
      .innerJoin(venues, eq(events.venueId, venues.id))
      .where(eq(events.id, eventId))
      .limit(1);
    if (!head) return null;

    const [priceRows, seatRows] = await Promise.all([
      this.db.select().from(eventPrices).where(eq(eventPrices.eventId, eventId)),
      this.db
        .select({ section: sections, seat: seats })
        .from(seats)
        .innerJoin(sections, eq(seats.sectionId, sections.id))
        .where(eq(sections.venueId, head.venue.id))
        .orderBy(asc(sections.code), asc(seats.row), asc(seats.number)),
    ]);
    const prices = new Map(priceRows.map((p) => [p.sectionId, p.priceVnd]));

    // Inner join is safe: domain invariants guarantee every section has at least one seat (rows non-empty, seatsPerRow >= 1).
    const bySection = new Map<string, LayoutSectionView>();
    for (const { section, seat } of seatRows) {
      let view = bySection.get(section.id);
      if (!view) {
        view = {
          id: section.id,
          code: section.code,
          name: section.name,
          svgPath: section.svgPath,
          priceVnd: prices.get(section.id) ?? null,
          seats: [],
        };
        bySection.set(section.id, view);
      }
      view.seats.push({ id: seat.id, row: seat.row, number: seat.number, x: seat.x, y: seat.y });
    }

    const { event, venue } = head;
    return {
      eventId: event.id,
      status: event.status,
      publishedAt: event.publishedAt?.toISOString() ?? null,
      venue: { id: venue.id, name: venue.name, width: venue.width, height: venue.height },
      sections: [...bySection.values()],
    };
  }
}
