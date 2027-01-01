import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import type { CatalogServiceClient } from '@ticketing/contracts/catalog/v1';
import { ZodValidationPipe } from '@ticketing/platform';
import { firstValueFrom } from 'rxjs';
import { Roles } from '../auth/decorators.js';
import { CATALOG_CLIENT } from './catalog.controller.js';
import { type CreateEventBody, createEventBody, uuidParam } from './dto.js';
import { toEventJson, toVenuesJson } from './mappers.js';

@Roles('ADMIN')
@Controller('admin')
export class AdminCatalogController {
  constructor(@Inject(CATALOG_CLIENT) private readonly catalog: CatalogServiceClient) {}

  @Get('venues')
  async listVenues() {
    return toVenuesJson(await firstValueFrom(this.catalog.listVenues({})));
  }

  @Post('events')
  async create(@Body(new ZodValidationPipe(createEventBody)) body: CreateEventBody) {
    return toEventJson(await firstValueFrom(this.catalog.createEvent(body)));
  }

  @Post('events/:id/publish')
  @HttpCode(200)
  async publish(@Param('id', new ZodValidationPipe(uuidParam)) id: string) {
    return toEventJson(await firstValueFrom(this.catalog.publishEvent({ eventId: id })));
  }
}
