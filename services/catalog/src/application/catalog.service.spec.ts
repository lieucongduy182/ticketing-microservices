import { DomainError } from '@ticketing/ddd';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock, FakeLayouts, InMemoryEvents, InMemoryVenues, SeqIds } from '../../test/fakes.js';
import { Venue } from '../domain/venue.js';
import { CatalogService } from './catalog.service.js';

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected rejection');
};

const blueprint = {
  slug: 'hall',
  name: 'Hall',
  width: 400,
  height: 300,
  sections: [
    { code: '101', name: '101', rows: ['A'], seatsPerRow: 2, origin: { x: 50, y: 50 }, spacing: { x: 20, y: 25 } },
  ],
};
const startsAt = new Date('2027-02-01T00:00:00Z');

describe('CatalogService', () => {
  let venues: InMemoryVenues;
  let events: InMemoryEvents;
  let svc: CatalogService;
  let venue: Venue;

  beforeEach(async () => {
    venues = new InMemoryVenues();
    events = new InMemoryEvents();
    const ids = new SeqIds();
    svc = new CatalogService(venues, events, new FakeLayouts(events, venues), ids, new FakeClock());
    venue = Venue.fromBlueprint(blueprint, ids);
    await venues.insertIfAbsent(venue);
  });

  it('createEvent on an unknown venue is NOT_FOUND', async () => {
    expect(await codeOf(svc.createEvent({ venueId: 'nope', name: 'Concert', startsAt, prices: [] }))).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('hides a draft layout unless includeDraft, with the same message as a missing event', async () => {
    const { event } = await svc.createEvent({ venueId: venue.id, name: 'Concert', startsAt, prices: [] });
    const hidden = await codeOf(svc.getEventLayout(event.id, { includeDraft: false }));
    const missing = await codeOf(svc.getEventLayout('nope', { includeDraft: false }));
    expect(hidden).toEqual({ code: 'NOT_FOUND', message: 'Event not found' });
    expect(hidden).toEqual(missing);

    const layout = await svc.getEventLayout(event.id, { includeDraft: true });
    expect(layout.sections[0]?.priceVnd).toBeNull();
  });

  it('publishes a fully priced event and then lists it with its venue name', async () => {
    const { event } = await svc.createEvent({
      venueId: venue.id,
      name: 'Concert',
      startsAt,
      prices: [{ sectionId: venue.sections[0]!.id, priceVnd: 100n }],
    });
    await svc.publishEvent(event.id);
    const [listed] = await svc.listPublishedEvents();
    expect(listed).toMatchObject({ venueName: 'Hall', event: { id: event.id, status: 'PUBLISHED' } });
    expect((await svc.getEventLayout(event.id, { includeDraft: false })).sections[0]?.priceVnd).toBe(100n);
  });

  it('publishing an already published event is CONFLICT', async () => {
    const { event } = await svc.createEvent({
      venueId: venue.id,
      name: 'Concert',
      startsAt,
      prices: [{ sectionId: venue.sections[0]!.id, priceVnd: 100n }],
    });
    await svc.publishEvent(event.id);
    expect(await codeOf(svc.publishEvent(event.id))).toEqual({ code: 'CONFLICT', message: 'Event already published' });
  });

  it('a publish that loses the conditional write is CONFLICT', async () => {
    const { event } = await svc.createEvent({
      venueId: venue.id,
      name: 'Concert',
      startsAt,
      prices: [{ sectionId: venue.sections[0]!.id, priceVnd: 100n }],
    });
    const realFind = events.findById.bind(events);
    events.findById = async (id) => {
      const stale = await realFind(id);
      const rival = (await realFind(id))!;
      rival.publish(new Date());
      await events.publish(rival);
      return stale;
    };
    expect(await codeOf(svc.publishEvent(event.id))).toEqual({ code: 'CONFLICT', message: 'Event already published' });
  });

  it('publishing an event with unpriced sections is VALIDATION', async () => {
    const { event } = await svc.createEvent({ venueId: venue.id, name: 'Concert', startsAt, prices: [] });
    expect(await codeOf(svc.publishEvent(event.id))).toMatchObject({ code: 'VALIDATION' });
  });
});
