import {
  type Event,
  EventStatus,
  type EventLayout,
  type ListVenuesResponse,
} from '@ticketing/contracts/catalog/v1';

/** The one place proto shapes become JSON. Prices stay strings; empty proto timestamps become null. */
export const toEventJson = (e: Event) => ({
  id: e.id,
  venueId: e.venueId,
  venueName: e.venueName,
  name: e.name,
  startsAt: e.startsAt,
  status: e.status === EventStatus.EVENT_STATUS_PUBLISHED ? 'PUBLISHED' : 'DRAFT',
  publishedAt: e.publishedAt || null,
  prices: e.prices.map((p) => ({ sectionId: p.sectionId, priceVnd: p.priceVnd })),
});

export const toLayoutJson = (l: EventLayout) => ({
  eventId: l.eventId,
  publishedAt: l.publishedAt || null,
  venue: l.venue && { id: l.venue.id, name: l.venue.name, width: l.venue.width, height: l.venue.height },
  sections: l.sections.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    svgPath: s.svgPath,
    priceVnd: s.priceVnd ?? null,
    seats: s.seats.map((x) => ({ id: x.id, row: x.row, number: x.number, x: x.x, y: x.y })),
  })),
});

export const toVenuesJson = (r: ListVenuesResponse) => ({
  venues: r.venues.map((v) => ({
    id: v.id,
    slug: v.slug,
    name: v.name,
    sections: v.sections.map((s) => ({ id: s.id, code: s.code, name: s.name })),
  })),
});
