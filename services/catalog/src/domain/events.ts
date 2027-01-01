import type { DomainEvent } from '@ticketing/ddd';

export interface EventPublished extends DomainEvent {
  type: 'catalog.EventPublished';
  eventId: string;
  venueId: string;
}
