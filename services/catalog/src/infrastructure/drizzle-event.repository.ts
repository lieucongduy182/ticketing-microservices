import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { EventRepository } from '../application/ports.js';
import { Event } from '../domain/event.js';
import { eventPrices, events, sections, type CatalogDb } from './db/schema.js';

type EventRow = typeof events.$inferSelect;

export class DrizzleEventRepository implements EventRepository {
  constructor(private readonly db: CatalogDb) {}

  async insert(e: Event): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(events).values({
        id: e.id,
        venueId: e.venueId,
        name: e.name,
        startsAt: e.startsAt,
        status: e.status,
        publishedAt: e.publishedAt,
      });
      await this.writePrices(tx, e);
    });
  }

  /** Only status, publishedAt and prices change after creation. The service publishes through `publish`. */
  async save(e: Event): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.update(events).set({ status: e.status, publishedAt: e.publishedAt }).where(eq(events.id, e.id));
      await tx.delete(eventPrices).where(eq(eventPrices.eventId, e.id));
      await this.writePrices(tx, e);
    });
  }

  async publish(e: Event): Promise<boolean> {
    const rows = await this.db
      .update(events)
      .set({ status: 'PUBLISHED', publishedAt: e.publishedAt })
      .where(and(eq(events.id, e.id), eq(events.status, 'DRAFT')))
      .returning({ id: events.id });
    return rows.length > 0;
  }

  async findById(id: string): Promise<Event | null> {
    const rows = await this.db.select().from(events).where(eq(events.id, id)).limit(1);
    return (await this.hydrate(rows))[0] ?? null;
  }

  async listPublished(): Promise<Event[]> {
    const rows = await this.db
      .select()
      .from(events)
      .where(and(eq(events.status, 'PUBLISHED'), gt(events.startsAt, sql`now()`)))
      .orderBy(asc(events.startsAt), asc(events.id));
    return this.hydrate(rows);
  }

  private async writePrices(tx: Pick<CatalogDb, 'insert'>, e: Event): Promise<void> {
    if (e.prices.size === 0) return;
    await tx
      .insert(eventPrices)
      .values([...e.prices].map(([sectionId, priceVnd]) => ({ eventId: e.id, sectionId, priceVnd })));
  }

  /** Sections come from the venue's current sections, which stay stable because venues are immutable after insert (insertIfAbsent never changes an existing slug).
   * Two queries for any number of events: prices, and sections of the venues involved. */
  private async hydrate(rows: EventRow[]): Promise<Event[]> {
    if (rows.length === 0) return [];
    const [prices, secs] = await Promise.all([
      this.db.select().from(eventPrices).where(inArray(eventPrices.eventId, rows.map((r) => r.id))),
      this.db
        .select({ id: sections.id, code: sections.code, venueId: sections.venueId })
        .from(sections)
        .where(inArray(sections.venueId, [...new Set(rows.map((r) => r.venueId))]))
        .orderBy(asc(sections.code)),
    ]);
    return rows.map((r) =>
      Event.restore({
        ...r,
        sections: secs.filter((s) => s.venueId === r.venueId).map(({ id, code }) => ({ id, code })),
        prices: new Map(prices.filter((p) => p.eventId === r.id).map((p) => [p.sectionId, p.priceVnd])),
      }),
    );
  }
}
