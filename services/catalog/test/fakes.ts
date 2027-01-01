import type {
  Clock,
  EventLayoutView,
  EventRepository,
  IdGenerator,
  LayoutQuery,
  VenueRepository,
} from '../src/application/ports.js';
import { Event } from '../src/domain/event.js';
import { Venue } from '../src/domain/venue.js';

// Repos copy on read and write, like a DB would, so a forgotten write fails the tests.
const cloneVenue = (v: Venue) => Venue.restore(v);
const cloneEvent = (e: Event) => Event.restore(e);

export class InMemoryVenues implements VenueRepository {
  readonly items: Venue[] = [];
  async insertIfAbsent(v: Venue) {
    if (this.items.some((x) => x.slug === v.slug)) return 'exists' as const;
    this.items.push(cloneVenue(v));
    return 'inserted' as const;
  }
  async findById(id: string) {
    const v = this.items.find((x) => x.id === id);
    return v ? cloneVenue(v) : null;
  }
  async list() {
    return this.items.map(cloneVenue);
  }
}

export class InMemoryEvents implements EventRepository {
  readonly items: Event[] = [];
  async insert(e: Event) {
    this.items.push(cloneEvent(e));
  }
  async save(e: Event) {
    const i = this.items.findIndex((x) => x.id === e.id);
    if (i < 0) throw new Error('save of unknown event');
    this.items[i] = cloneEvent(e);
  }
  async publish(e: Event) {
    const i = this.items.findIndex((x) => x.id === e.id);
    if (i < 0 || this.items[i]!.status !== 'DRAFT') return false;
    this.items[i] = cloneEvent(e);
    return true;
  }
  async findById(id: string) {
    const e = this.items.find((x) => x.id === id);
    return e ? cloneEvent(e) : null;
  }
  async listPublished() {
    return this.items.filter((x) => x.status === 'PUBLISHED').map(cloneEvent);
  }
}

export class FakeLayouts implements LayoutQuery {
  constructor(private readonly events: InMemoryEvents, private readonly venues: InMemoryVenues) {}
  async getLayout(eventId: string): Promise<EventLayoutView | null> {
    const e = this.events.items.find((x) => x.id === eventId);
    const v = e && this.venues.items.find((x) => x.id === e.venueId);
    if (!e || !v) return null;
    return {
      eventId: e.id,
      status: e.status,
      publishedAt: e.publishedAt?.toISOString() ?? null,
      venue: { id: v.id, name: v.name, width: v.width, height: v.height },
      sections: v.sections.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        svgPath: s.svgPath,
        priceVnd: e.prices.get(s.id) ?? null,
        seats: s.seats.map((t) => ({ ...t })),
      })),
    };
  }
}

export class FakeClock implements Clock {
  now() {
    return new Date('2027-01-01T00:00:00Z');
  }
}

export class SeqIds implements IdGenerator {
  private n = 0;
  next() {
    return `id-${++this.n}`;
  }
}
