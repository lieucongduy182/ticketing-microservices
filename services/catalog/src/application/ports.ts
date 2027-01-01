import type { Event, EventStatus } from '../domain/event.js';
import type { Venue } from '../domain/venue.js';

export interface VenueRepository {
  /** Keyed by slug; writes venue, sections and seats in one transaction. */
  insertIfAbsent(v: Venue): Promise<'inserted' | 'exists'>;
  findById(id: string): Promise<Venue | null>;
  /** Sections are returned without seats. */
  list(): Promise<Venue[]>;
}

export interface EventRepository {
  insert(e: Event): Promise<void>;
  /** Persists price changes of a draft. */
  save(e: Event): Promise<void>;
  /** Atomic DRAFT→PUBLISHED; false when the event was no longer a draft (lost a race). */
  publish(e: Event): Promise<boolean>;
  findById(id: string): Promise<Event | null>;
  listPublished(): Promise<Event[]>;
}

export interface LayoutSeatView {
  id: string;
  row: string;
  number: number;
  x: number;
  y: number;
}

export interface LayoutSectionView {
  id: string;
  code: string;
  name: string;
  svgPath: string;
  /** null: section not priced yet (only possible on a draft event). */
  priceVnd: bigint | null;
  seats: LayoutSeatView[];
}

export interface EventLayoutView {
  eventId: string;
  status: EventStatus;
  publishedAt: string | null;
  venue: { id: string; name: string; width: number; height: number };
  sections: LayoutSectionView[];
}

export interface LayoutQuery {
  getLayout(eventId: string): Promise<EventLayoutView | null>;
}

export interface IdGenerator {
  next(): string;
}

export interface Clock {
  now(): Date;
}
