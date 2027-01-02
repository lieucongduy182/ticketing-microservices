import { conflict, notFound } from '@ticketing/ddd';
import { Event } from '../domain/event.js';
import type { Venue } from '../domain/venue.js';
import type { Clock, EventLayoutView, EventRepository, IdGenerator, LayoutQuery, VenueRepository } from './ports.js';

/** The wire Event carries the venue name, which the aggregate does not hold. */
export interface EventView {
  event: Event;
  venueName: string;
}

interface Visibility {
  includeDraft: boolean;
}

const EVENT_NOT_FOUND = 'Event not found';
const ALREADY_PUBLISHED = 'Event already published';

export class CatalogService {
  constructor(
    private readonly venues: VenueRepository,
    private readonly events: EventRepository,
    private readonly layouts: LayoutQuery,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  listVenues(): Promise<Venue[]> {
    return this.venues.list();
  }

  async createEvent(p: {
    venueId: string;
    name: string;
    startsAt: Date;
    prices: { sectionId: string; priceVnd: bigint }[];
  }): Promise<EventView> {
    const venue = await this.venues.findById(p.venueId);
    if (!venue) throw notFound('Venue not found');
    const event = Event.create({ id: this.ids.next(), venue, name: p.name, startsAt: p.startsAt, now: this.clock.now() });
    for (const { sectionId, priceVnd } of p.prices) event.setPrice(sectionId, priceVnd);
    await this.events.insert(event);
    return { event, venueName: venue.name };
  }

  async publishEvent(id: string): Promise<EventView> {
    const event = await this.events.findById(id);
    if (!event) throw notFound(EVENT_NOT_FOUND);
    if (event.status !== 'DRAFT') throw conflict(ALREADY_PUBLISHED);
    event.publish(this.clock.now());
    if (!(await this.events.publish(event))) throw conflict(ALREADY_PUBLISHED);
    return this.viewOf(event);
  }

  async listPublishedEvents(): Promise<EventView[]> {
    return this.withVenueNames(await this.events.listPublished());
  }

  async getEvent(id: string, { includeDraft }: Visibility): Promise<EventView> {
    const event = await this.events.findById(id);
    if (!event || (event.status === 'DRAFT' && !includeDraft)) throw notFound(EVENT_NOT_FOUND);
    return this.viewOf(event);
  }

  async getEventLayout(id: string, { includeDraft }: Visibility): Promise<EventLayoutView> {
    const layout = await this.layouts.getLayout(id);
    if (!layout || (layout.status === 'DRAFT' && !includeDraft)) throw notFound(EVENT_NOT_FOUND);
    return layout;
  }

  private async viewOf(event: Event): Promise<EventView> {
    return (await this.withVenueNames([event]))[0]!;
  }

  /** One venue listing (no seats) serves any number of events. */
  private async withVenueNames(events: Event[]): Promise<EventView[]> {
    if (events.length === 0) return [];
    const names = new Map((await this.venues.list()).map((v) => [v.id, v.name]));
    return events.map((event) => ({ event, venueName: names.get(event.venueId) ?? '' }));
  }
}
