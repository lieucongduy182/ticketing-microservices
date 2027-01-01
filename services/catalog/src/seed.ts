import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { loadEnv, runMigrations, SystemClock, UuidV7Generator } from '@ticketing/platform';
import { CatalogService } from './application/catalog.service.js';
import { Venue } from './domain/venue.js';
import type { VenueBlueprint } from './domain/venue-blueprint.js';
import { catalogEnvSchema } from './env.js';
import { DrizzleEventRepository } from './infrastructure/drizzle-event.repository.js';
import { DrizzleLayoutQuery } from './infrastructure/drizzle-layout.query.js';
import { DrizzleVenueRepository } from './infrastructure/drizzle-venue.repository.js';

const EVENT_NAME = 'Demo Night';
const DAYS_AHEAD = 30;
const PRICE_BY_SECTION: Record<string, bigint> = {
  '101': 2_500_000n,
  '102': 2_500_000n,
  '103': 2_500_000n,
  '104': 1_800_000n,
  '105': 1_800_000n,
  '106': 1_800_000n,
  '201': 800_000n,
  '202': 800_000n,
  '203': 800_000n,
};

const env = loadEnv(catalogEnvSchema);
const blueprint = JSON.parse(
  readFileSync(fileURLToPath(new URL('../seed/demo-arena.json', import.meta.url)), 'utf8'),
) as VenueBlueprint;

await runMigrations(env.DATABASE_URL, fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url)));
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
try {
  const db = drizzle(pool);
  const venues = new DrizzleVenueRepository(db);
  const events = new DrizzleEventRepository(db);
  const ids = new UuidV7Generator();
  const clock = new SystemClock();
  const catalog = new CatalogService(venues, events, new DrizzleLayoutQuery(db), ids, clock);

  const venueResult = await venues.insertIfAbsent(Venue.fromBlueprint(blueprint, ids));
  console.log(`Venue ${blueprint.slug} ${venueResult === 'inserted' ? 'created' : 'already exists'}`);

  const venue = (await venues.list()).find((v) => v.slug === blueprint.slug);
  if (!venue) throw new Error(`Venue ${blueprint.slug} missing after insert`);

  if ((await catalog.listPublishedEvents()).some((v) => v.event.name === EVENT_NAME)) {
    console.log(`Event "${EVENT_NAME}" already exists`);
  } else {
    const startsAt = new Date(clock.now().getTime() + DAYS_AHEAD * 24 * 60 * 60 * 1000);
    const prices = venue.sections.map((s) => {
      const priceVnd = PRICE_BY_SECTION[s.code];
      if (priceVnd === undefined) throw new Error(`No seed price for section ${s.code}`);
      return { sectionId: s.id, priceVnd };
    });
    const { event } = await catalog.createEvent({ venueId: venue.id, name: EVENT_NAME, startsAt, prices });
    await catalog.publishEvent(event.id);
    console.log(`Event "${EVENT_NAME}" created and published`);
  }
} finally {
  await pool.end();
}
