import { asc, eq } from 'drizzle-orm';
import type { VenueRepository } from '../application/ports.js';
import { Venue, type Seat, type Section } from '../domain/venue.js';
import { seats, sections, venues, type CatalogDb } from './db/schema.js';

// Postgres caps a statement at 65535 bind parameters; a seat row binds 6.
const SEAT_INSERT_CHUNK = 5000;

export class DrizzleVenueRepository implements VenueRepository {
  constructor(private readonly db: CatalogDb) {}

  async insertIfAbsent(v: Venue): Promise<'inserted' | 'exists'> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(venues)
        .values({ id: v.id, slug: v.slug, name: v.name, width: v.width, height: v.height })
        .onConflictDoNothing({ target: venues.slug })
        .returning({ id: venues.id });
      if (inserted.length === 0) return 'exists';

      await tx.insert(sections).values(
        v.sections.map((s) => ({ id: s.id, venueId: v.id, code: s.code, name: s.name, svgPath: s.svgPath })),
      );
      const rows = v.sections.flatMap((s) =>
        s.seats.map((t) => ({ id: t.id, sectionId: s.id, row: t.row, number: t.number, x: t.x, y: t.y })),
      );
      for (let i = 0; i < rows.length; i += SEAT_INSERT_CHUNK) {
        await tx.insert(seats).values(rows.slice(i, i + SEAT_INSERT_CHUNK));
      }
      return 'inserted';
    });
  }

  async findById(id: string): Promise<Venue | null> {
    const [venue] = await this.db.select().from(venues).where(eq(venues.id, id)).limit(1);
    if (!venue) return null;
    const secs = await this.db.select().from(sections).where(eq(sections.venueId, id)).orderBy(asc(sections.code));
    const seatRows = await this.db
      .select({ seat: seats })
      .from(seats)
      .innerJoin(sections, eq(seats.sectionId, sections.id))
      .where(eq(sections.venueId, id))
      .orderBy(asc(seats.row), asc(seats.number));

    const bySection = new Map<string, Seat[]>();
    for (const { seat } of seatRows) {
      const list = bySection.get(seat.sectionId) ?? [];
      list.push({ id: seat.id, row: seat.row, number: seat.number, x: seat.x, y: seat.y });
      bySection.set(seat.sectionId, list);
    }
    return Venue.restore({ ...venue, sections: secs.map((s) => toSection(s, bySection.get(s.id) ?? [])) });
  }

  async list(): Promise<Venue[]> {
    const [venueRows, sectionRows] = await Promise.all([
      this.db.select().from(venues).orderBy(asc(venues.name), asc(venues.slug)),
      this.db.select().from(sections).orderBy(asc(sections.code)),
    ]);
    return venueRows.map((v) =>
      Venue.restore({
        ...v,
        sections: sectionRows.filter((s) => s.venueId === v.id).map((s) => toSection(s, [])),
      }),
    );
  }
}

const toSection = (s: typeof sections.$inferSelect, seatList: Seat[]): Section => ({
  id: s.id,
  code: s.code,
  name: s.name,
  svgPath: s.svgPath,
  seats: seatList,
});
