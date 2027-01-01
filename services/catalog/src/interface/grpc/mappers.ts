import {
  type Event as ProtoEvent,
  EventStatus as ProtoEventStatus,
  type EventLayout,
  type SectionPrice,
  type VenueSummary,
} from '@ticketing/contracts/catalog/v1';
import { validation } from '@ticketing/ddd';
import { z } from 'zod';
import type { EventView } from '../../application/catalog.service.js';
import type { EventLayoutView } from '../../application/ports.js';
import type { EventStatus } from '../../domain/event.js';
import type { Venue } from '../../domain/venue.js';

const STATUSES: Record<EventStatus, ProtoEventStatus> = {
  DRAFT: ProtoEventStatus.EVENT_STATUS_DRAFT,
  PUBLISHED: ProtoEventStatus.EVENT_STATUS_PUBLISHED,
};

// An offset is required so the instant never depends on the host timezone.
const ISO_WITH_OFFSET = z.iso.datetime({ offset: true });

// Postgres uuid columns reject anything else with an error that would surface as INTERNAL.
export const parseId = (id: string): string => {
  if (!z.uuid().safeParse(id).success) throw validation('id must be a UUID');
  return id;
};

export const parseStartsAt = (iso: string): Date => {
  if (!ISO_WITH_OFFSET.safeParse(iso).success) {
    throw validation('starts_at must be an ISO-8601 timestamp with a UTC offset');
  }
  return new Date(iso);
};

export const fromProtoPrices = (prices: SectionPrice[]) =>
  prices.map((p) => ({ sectionId: parseId(p.sectionId), priceVnd: BigInt(p.priceVnd) }));

export const toProtoVenue = (v: Venue): VenueSummary => ({
  id: v.id,
  slug: v.slug,
  name: v.name,
  sections: v.sections.map((s) => ({ id: s.id, code: s.code, name: s.name })),
});

export const toProtoEvent = ({ event, venueName }: EventView): ProtoEvent => ({
  id: event.id,
  venueId: event.venueId,
  venueName,
  name: event.name,
  startsAt: event.startsAt.toISOString(),
  status: STATUSES[event.status],
  publishedAt: event.publishedAt?.toISOString() ?? '',
  prices: [...event.prices].map(([sectionId, priceVnd]) => ({ sectionId, priceVnd: priceVnd.toString() })),
});

export const toProtoLayout = (l: EventLayoutView): EventLayout => ({
  eventId: l.eventId,
  publishedAt: l.publishedAt ?? '',
  venue: l.venue,
  sections: l.sections.map((s) => ({
    ...s,
    priceVnd: s.priceVnd?.toString(),
  })),
});
