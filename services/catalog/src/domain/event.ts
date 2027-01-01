import { AggregateRoot, conflict, validation } from '@ticketing/ddd';
import type { EventPublished } from './events.js';
import type { Venue } from './venue.js';

export type EventStatus = 'DRAFT' | 'PUBLISHED';

export interface EventSection {
  id: string;
  code: string;
}

const NAME_MIN = 3;
const NAME_MAX = 120;

export class Event extends AggregateRoot {
  private constructor(
    id: string,
    readonly venueId: string,
    readonly name: string,
    private readonly _startsAt: Date,
    readonly sections: readonly EventSection[],
    private _status: EventStatus,
    private _publishedAt: Date | null,
    private readonly _prices: Map<string, bigint>,
  ) {
    super(id);
  }

  get startsAt(): Date {
    return new Date(this._startsAt);
  }
  get status(): EventStatus {
    return this._status;
  }
  get publishedAt(): Date | null {
    return this._publishedAt && new Date(this._publishedAt);
  }
  get prices(): ReadonlyMap<string, bigint> {
    return this._prices;
  }

  static create(p: { id: string; venue: Venue; name: string; startsAt: Date; now: Date }): Event {
    const name = p.name.trim();
    if (name.length < NAME_MIN || name.length > NAME_MAX) {
      throw validation(`Event name must be ${NAME_MIN}-${NAME_MAX} characters`);
    }
    if (Number.isNaN(p.startsAt.getTime())) throw validation('Event start time is invalid');
    if (p.startsAt.getTime() <= p.now.getTime()) throw validation('Event must start in the future');
    const sections = p.venue.sections.map((s) => ({ id: s.id, code: s.code }));
    return new Event(p.id, p.venue.id, name, new Date(p.startsAt), sections, 'DRAFT', null, new Map());
  }

  /** Rebuild from persistence. */
  static restore(p: {
    id: string;
    venueId: string;
    name: string;
    startsAt: Date;
    sections: readonly EventSection[];
    status: EventStatus;
    publishedAt: Date | null;
    prices: ReadonlyMap<string, bigint>;
  }): Event {
    return new Event(p.id, p.venueId, p.name, new Date(p.startsAt), p.sections.map((s) => ({ ...s })), p.status, p.publishedAt && new Date(p.publishedAt), new Map(p.prices));
  }

  setPrice(sectionId: string, priceVnd: bigint): void {
    this.assertDraft();
    if (!this.sections.some((s) => s.id === sectionId)) throw validation('Section does not belong to the venue');
    if (priceVnd <= 0n) throw validation('Price must be positive');
    this._prices.set(sectionId, priceVnd);
  }

  publish(now: Date): void {
    this.assertDraft();
    const missing = this.sections.filter((s) => !this._prices.has(s.id)).map((s) => s.code);
    if (missing.length > 0) throw validation('Sections without price', { missingSections: missing });
    this._status = 'PUBLISHED';
    this._publishedAt = new Date(now);
    const e: EventPublished = { type: 'catalog.EventPublished', eventId: this.id, venueId: this.venueId, occurredAt: new Date(now) };
    this.record(e);
  }

  private assertDraft(): void {
    if (this._status !== 'DRAFT') throw conflict('Published events are immutable');
  }
}
