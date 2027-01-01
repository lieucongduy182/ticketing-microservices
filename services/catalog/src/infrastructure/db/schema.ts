import type { Database } from '@ticketing/platform';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  doublePrecision,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const venues = pgTable('venues', {
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
});

export const sections = pgTable(
  'sections',
  {
    id: uuid('id').primaryKey(),
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    svgPath: text('svg_path').notNull(),
  },
  (t) => [unique('sections_venue_code_uq').on(t.venueId, t.code)],
);

export const seats = pgTable(
  'seats',
  {
    id: uuid('id').primaryKey(),
    sectionId: uuid('section_id')
      .notNull()
      .references(() => sections.id),
    row: text('row').notNull(),
    number: integer('number').notNull(),
    x: doublePrecision('x').notNull(),
    y: doublePrecision('y').notNull(),
  },
  (t) => [unique('seats_section_row_number_uq').on(t.sectionId, t.row, t.number)],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey(),
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id),
    name: text('name').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    status: text('status').$type<'DRAFT' | 'PUBLISHED'>().notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (t) => [check('events_status_check', sql`${t.status} in ('DRAFT', 'PUBLISHED')`)],
);

export const eventPrices = pgTable(
  'event_prices',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    sectionId: uuid('section_id')
      .notNull()
      .references(() => sections.id),
    priceVnd: bigint('price_vnd', { mode: 'bigint' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.sectionId] })],
);

export const schema = { venues, sections, seats, events, eventPrices };
// Repositories use the query builder only, so any schema-typed Database fits.
export type CatalogDb = Database<Record<string, unknown>>;
