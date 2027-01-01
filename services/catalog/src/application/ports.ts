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
  save(e: Event): Promise<void>;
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
  /** 0n while the section has no price yet (draft events). */
  priceVnd: bigint;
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
