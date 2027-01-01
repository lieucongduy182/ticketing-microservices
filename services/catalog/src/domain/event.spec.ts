import { Event } from './event.js';
import type { VenueBlueprint } from './venue-blueprint.js';
import { Venue } from './venue.js';

const ids = () => {
  let n = 0;
  return { next: () => `id-${++n}` };
};

const section = (code: string, y: number) => ({
  code,
  name: code,
  rows: ['A'],
  seatsPerRow: 2,
  origin: { x: 50, y },
  spacing: { x: 20, y: 25 },
});
const bp: VenueBlueprint = { slug: 'hall', name: 'Hall', width: 400, height: 300, sections: [section('101', 50), section('102', 150)] };

const now = new Date('2027-01-01T00:00:00Z');
const later = new Date('2027-02-01T00:00:00Z');

const draft = () => {
  const venue = Venue.fromBlueprint(bp, ids());
  const event = Event.create({ id: 'e1', venue, name: '  Concert  ', startsAt: later, now });
  return { venue, event, s101: venue.sections[0]!, s102: venue.sections[1]! };
};

const thrown = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as { code: string; details?: Record<string, unknown> };
  }
  throw new Error('expected to throw');
};

describe('Event.create', () => {
  it('trims the name, starts as DRAFT and captures venue sections', () => {
    const { event, venue } = draft();
    expect(event.name).toBe('Concert');
    expect(event.status).toBe('DRAFT');
    expect(event.venueId).toBe(venue.id);
    expect(event.sections.map((s) => s.code)).toEqual(['101', '102']);
    expect(event.publishedAt).toBeNull();
  });

  it('rejects startsAt not after now', () => {
    const venue = Venue.fromBlueprint(bp, ids());
    const e = thrown(() => Event.create({ id: 'e', venue, name: 'Concert', startsAt: now, now }));
    expect(e.code).toBe('VALIDATION');
  });

  it('rejects an Invalid Date', () => {
    const venue = Venue.fromBlueprint(bp, ids());
    const e = thrown(() => Event.create({ id: 'e', venue, name: 'Concert', startsAt: new Date('nope'), now }));
    expect(e.code).toBe('VALIDATION');
  });

  it.each(['ab', '  ab  ', 'x'.repeat(121)])('rejects name %j', (name) => {
    const venue = Venue.fromBlueprint(bp, ids());
    expect(thrown(() => Event.create({ id: 'e', venue, name, startsAt: later, now })).code).toBe('VALIDATION');
  });
});

describe('Event.setPrice', () => {
  it('sets a price per section', () => {
    const { event, s101 } = draft();
    event.setPrice(s101.id, 500_000n);
    expect(event.prices.get(s101.id)).toBe(500_000n);
  });

  it('rejects a section of another venue', () => {
    const { event } = draft();
    expect(thrown(() => event.setPrice('nope', 1n)).code).toBe('VALIDATION');
  });

  it.each([0n, -1n])('rejects price %s', (p) => {
    const { event, s101 } = draft();
    expect(thrown(() => event.setPrice(s101.id, p)).code).toBe('VALIDATION');
  });
});

describe('Event.publish', () => {
  it('lists unpriced section codes', () => {
    const { event, s101 } = draft();
    event.setPrice(s101.id, 100n);
    const e = thrown(() => event.publish(now));
    expect(e.code).toBe('VALIDATION');
    expect(e.details?.missingSections).toEqual(['102']);
  });

  it('publishes once, records EventPublished, then is immutable', () => {
    const { event, venue, s101, s102 } = draft();
    event.setPrice(s101.id, 100n);
    event.setPrice(s102.id, 200n);
    event.publish(now);
    expect(event.status).toBe('PUBLISHED');
    expect(event.publishedAt).toEqual(now);
    expect(event.pullEvents()).toEqual([
      { type: 'catalog.EventPublished', eventId: 'e1', venueId: venue.id, occurredAt: now },
    ]);
    expect(thrown(() => event.setPrice(s101.id, 300n)).code).toBe('CONFLICT');
    expect(thrown(() => event.publish(now)).code).toBe('CONFLICT');
  });
});

describe('Event immutability', () => {
  it('returns copies of dates', () => {
    const { event } = draft();
    event.startsAt.setFullYear(1999);
    expect(event.startsAt).toEqual(later);
    const input = new Date(later);
    const venue = Venue.fromBlueprint(bp, ids());
    const e2 = Event.create({ id: 'e2', venue, name: 'Concert', startsAt: input, now });
    input.setFullYear(1999);
    expect(e2.startsAt).toEqual(later);
    e2.setPrice(venue.sections[0]!.id, 1n);
    e2.setPrice(venue.sections[1]!.id, 1n);
    e2.publish(now);
    e2.publishedAt!.setFullYear(1999);
    expect(e2.publishedAt).toEqual(now);
  });

  it('reports CONFLICT before validating the section once published', () => {
    const { event, s101, s102 } = draft();
    event.setPrice(s101.id, 1n);
    event.setPrice(s102.id, 1n);
    event.publish(now);
    expect(thrown(() => event.setPrice('unknown', 1n)).code).toBe('CONFLICT');
  });
});

describe('Event.restore', () => {
  it('rebuilds state without recording events', () => {
    const { event, s101 } = draft();
    const copy = Event.restore({
      id: event.id,
      venueId: event.venueId,
      name: event.name,
      startsAt: event.startsAt,
      sections: event.sections,
      status: 'PUBLISHED',
      publishedAt: now,
      prices: new Map([[s101.id, 100n]]),
    });
    expect(copy.pullEvents()).toEqual([]);
    expect(copy.status).toBe('PUBLISHED');
    expect(copy.prices.get(s101.id)).toBe(100n);
  });
});
