import { fileURLToPath } from 'node:url';
import { startPostgres, type TestPostgres } from '@ticketing/platform/testing';
import { count } from 'drizzle-orm';
import { Event } from '../domain/event.js';
import { Venue } from '../domain/venue.js';
import { seats } from './db/schema.js';
import { DrizzleEventRepository } from './drizzle-event.repository.js';
import { DrizzleLayoutQuery } from './drizzle-layout.query.js';
import { DrizzleVenueRepository } from './drizzle-venue.repository.js';

const migrationsFolder = fileURLToPath(new URL('./db/migrations', import.meta.url));
const now = new Date('2027-01-01T00:00:00Z');
const startsAt = new Date('2027-06-01T19:00:00Z');

let pg: TestPostgres;
let venues: DrizzleVenueRepository;
let events: DrizzleEventRepository;
let layouts: DrizzleLayoutQuery;
let n = 0;
const ids = { next: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` };

const newVenue = (slug: string) =>
  Venue.fromBlueprint(
    {
      slug,
      name: 'Hall',
      width: 200,
      height: 100,
      sections: [
        // Declared out of order on purpose: reads must sort by code.
        { code: 'B', name: 'Back', rows: ['A', 'B'], seatsPerRow: 2, origin: { x: 10, y: 60 }, spacing: { x: 10, y: 10 } },
        { code: 'A', name: 'Front', rows: ['A', 'B'], seatsPerRow: 2, origin: { x: 10, y: 10 }, spacing: { x: 10, y: 10 } },
      ],
    },
    ids,
  );

beforeAll(async () => {
  pg = await startPostgres({ migrationsFolder });
  venues = new DrizzleVenueRepository(pg.db);
  events = new DrizzleEventRepository(pg.db);
  layouts = new DrizzleLayoutQuery(pg.db);
});
afterAll(() => pg.stop());

const seatCount = async () => (await pg.db.select({ c: count() }).from(seats))[0]!.c;

describe('DrizzleVenueRepository', () => {
  it('insertIfAbsent inserts once, then reports exists without touching seats', async () => {
    const v = newVenue('hall-1');
    expect(await venues.insertIfAbsent(v)).toBe('inserted');
    const after = await seatCount();
    expect(await venues.insertIfAbsent(newVenue('hall-1'))).toBe('exists');
    expect(await seatCount()).toBe(after);
    expect(after).toBeGreaterThanOrEqual(8);
  });

  it('findById restores the venue with sections and seats', async () => {
    const v = newVenue('hall-2');
    await venues.insertIfAbsent(v);
    const found = await venues.findById(v.id);
    expect(found).toMatchObject({ id: v.id, slug: 'hall-2', name: 'Hall', width: 200, height: 100 });
    expect(found?.sections.map((s) => s.code)).toEqual(['A', 'B']);
    const original = v.sections.find((s) => s.code === 'A')!;
    expect(found?.sections[0]).toEqual(original);
    expect(await venues.findById(ids.next())).toBeNull();
  });

  it('list returns sections without seats', async () => {
    const v = newVenue('hall-3');
    await venues.insertIfAbsent(v);
    const listed = (await venues.list()).find((x) => x.id === v.id);
    expect(listed?.sections.map((s) => s.code)).toEqual(['A', 'B']);
    expect(listed?.sections.every((s) => s.seats.length === 0)).toBe(true);
  });
});

describe('DrizzleEventRepository', () => {
  it('round-trips an event with prices through insert/save/findById', async () => {
    const v = newVenue('hall-4');
    await venues.insertIfAbsent(v);
    const e = Event.create({ id: ids.next(), venue: v, name: 'Concert', startsAt, now });
    await events.insert(e);
    expect((await events.findById(e.id))?.prices.size).toBe(0);

    for (const s of v.sections) e.setPrice(s.id, 1_500_000n);
    e.publish(now);
    await events.save(e);

    const found = await events.findById(e.id);
    expect(found).toMatchObject({ id: e.id, venueId: v.id, name: 'Concert', status: 'PUBLISHED' });
    expect(found?.startsAt).toEqual(startsAt);
    expect(found?.publishedAt).toEqual(now);
    expect(found?.prices).toEqual(new Map(e.prices));
    expect(found?.sections.map((s) => s.code)).toEqual(['A', 'B']);
    expect(await events.findById(ids.next())).toBeNull();
  });

  it('listPublished returns only published events', async () => {
    const v = newVenue('hall-5');
    await venues.insertIfAbsent(v);
    const draft = Event.create({ id: ids.next(), venue: v, name: 'Draft show', startsAt, now });
    const pub = Event.create({ id: ids.next(), venue: v, name: 'Public show', startsAt, now });
    for (const s of v.sections) pub.setPrice(s.id, 100n);
    pub.publish(now);
    await events.insert(draft);
    await events.insert(pub);
    const listed = (await events.listPublished()).map((x) => x.id);
    expect(listed).toContain(pub.id);
    expect(listed).not.toContain(draft.id);
  });

  it('listPublished leaves out events that already started', async () => {
    const v = newVenue('hall-5b');
    await venues.insertIfAbsent(v);
    const past = new Date('2020-06-01T19:00:00Z');
    const old = Event.create({ id: ids.next(), venue: v, name: 'Old show', startsAt: past, now: new Date('2020-01-01T00:00:00Z') });
    for (const s of v.sections) old.setPrice(s.id, 100n);
    old.publish(now);
    await events.insert(old);
    expect((await events.listPublished()).map((x) => x.id)).not.toContain(old.id);
  });
});

describe('DrizzleLayoutQuery', () => {
  it('returns ordered sections and seats with bigint prices and status', async () => {
    const v = newVenue('hall-6');
    await venues.insertIfAbsent(v);
    const e = Event.create({ id: ids.next(), venue: v, name: 'Layout show', startsAt, now });
    const [secB, secA] = [v.sections.find((s) => s.code === 'B')!, v.sections.find((s) => s.code === 'A')!];
    e.setPrice(secA.id, 2_000_000n);
    e.setPrice(secB.id, 9_007_199_254_740_993n);
    e.publish(now);
    await events.insert(e);

    const layout = await layouts.getLayout(e.id);
    expect(layout).toMatchObject({
      eventId: e.id,
      status: 'PUBLISHED',
      publishedAt: now.toISOString(),
      venue: { id: v.id, name: 'Hall', width: 200, height: 100 },
    });
    expect(layout?.sections.map((s) => s.code)).toEqual(['A', 'B']);
    expect(layout?.sections.map((s) => s.priceVnd)).toEqual([2_000_000n, 9_007_199_254_740_993n]);
    expect(layout?.sections[0]).toMatchObject({ id: secA.id, name: 'Front', svgPath: secA.svgPath });
    expect(layout?.sections[0]?.seats.map((s) => `${s.row}${s.number}`)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(layout?.sections[0]?.seats[0]).toEqual({ ...secA.seats[0] });
  });

  it('returns a null price for an unpriced section of a draft event', async () => {
    const v = newVenue('hall-7');
    await venues.insertIfAbsent(v);
    const e = Event.create({ id: ids.next(), venue: v, name: 'Draft layout', startsAt, now });
    e.setPrice(v.sections.find((s) => s.code === 'A')!.id, 500_000n);
    await events.insert(e);

    const layout = await layouts.getLayout(e.id);
    expect(layout?.status).toBe('DRAFT');
    expect(layout?.publishedAt).toBeNull();
    expect(layout?.sections.map((s) => s.priceVnd)).toEqual([500_000n, null]);
  });

  it('returns null for an unknown event', async () => {
    expect(await layouts.getLayout(ids.next())).toBeNull();
  });
});
