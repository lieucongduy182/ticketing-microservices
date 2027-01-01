import { Controller } from '@nestjs/common';
import {
  type CatalogServiceController,
  CatalogServiceControllerMethods,
  type CreateEventRequest,
  type Event,
  type EventLayout,
  type GetEventLayoutRequest,
  type GetEventRequest,
  type ListPublishedEventsResponse,
  type ListVenuesResponse,
  type PublishEventRequest,
} from '@ticketing/contracts/catalog/v1';
import { CatalogService } from '../../application/catalog.service.js';
import { fromProtoPrices, parseId, parseStartsAt, toProtoEvent, toProtoLayout, toProtoVenue } from './mappers.js';

@Controller()
@CatalogServiceControllerMethods()
export class CatalogGrpcController implements CatalogServiceController {
  constructor(private readonly catalog: CatalogService) {}

  async listVenues(): Promise<ListVenuesResponse> {
    return { venues: (await this.catalog.listVenues()).map(toProtoVenue) };
  }

  async createEvent(req: CreateEventRequest): Promise<Event> {
    return toProtoEvent(
      await this.catalog.createEvent({
        venueId: parseId(req.venueId),
        name: req.name,
        startsAt: parseStartsAt(req.startsAt),
        prices: fromProtoPrices(req.prices),
      }),
    );
  }

  async publishEvent(req: PublishEventRequest): Promise<Event> {
    return toProtoEvent(await this.catalog.publishEvent(parseId(req.eventId)));
  }

  async listPublishedEvents(): Promise<ListPublishedEventsResponse> {
    return { events: (await this.catalog.listPublishedEvents()).map(toProtoEvent) };
  }

  async getEvent(req: GetEventRequest): Promise<Event> {
    return toProtoEvent(await this.catalog.getEvent(parseId(req.eventId), { includeDraft: req.includeDraft }));
  }

  async getEventLayout(req: GetEventLayoutRequest): Promise<EventLayout> {
    return toProtoLayout(await this.catalog.getEventLayout(parseId(req.eventId), { includeDraft: req.includeDraft }));
  }
}
