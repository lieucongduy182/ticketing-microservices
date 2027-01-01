import { Controller, Get, Headers, Inject, Param, Req, Res } from '@nestjs/common';
import type { CatalogServiceClient } from '@ticketing/contracts/catalog/v1';
import { Public, ZodValidationPipe } from '@ticketing/platform';
import type { Request, Response } from 'express';
import { firstValueFrom } from 'rxjs';
import type { AuthUser } from '../auth/decorators.js';
import { uuidParam } from './dto.js';
import { toEventJson, toLayoutJson } from './mappers.js';

export const CATALOG_CLIENT = Symbol('CATALOG_CLIENT');

const PUBLIC_CACHE = 'public, max-age=300, s-maxage=86400';

const matches = (ifNoneMatch: string | undefined, etag: string) =>
  ifNoneMatch?.split(',').some((t) => t.trim().replace(/^W\//, '') === etag) ?? false;

@Public()
@Controller('events')
export class CatalogController {
  constructor(@Inject(CATALOG_CLIENT) private readonly catalog: CatalogServiceClient) {}

  @Get()
  async list() {
    const { events } = await firstValueFrom(this.catalog.listPublishedEvents({}));
    return { events: events.map(toEventJson) };
  }

  @Get(':id')
  async get(@Param('id', new ZodValidationPipe(uuidParam)) id: string) {
    return toEventJson(await firstValueFrom(this.catalog.getEvent({ eventId: id, includeDraft: false })));
  }

  @Get(':id/layout')
  async layout(
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Req() req: Request & { user?: AuthUser },
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const includeDraft = req.user?.role === 'ADMIN';
    const layout = await firstValueFrom(this.catalog.getEventLayout({ eventId: id, includeDraft }));
    if (includeDraft) {
      res.setHeader('Cache-Control', 'private, no-store');
    } else {
      res.setHeader('Cache-Control', PUBLIC_CACHE);
      if (layout.publishedAt) {
        const etag = `"layout-${id}-${Date.parse(layout.publishedAt)}"`;
        res.setHeader('ETag', etag);
        if (matches(ifNoneMatch, etag)) {
          res.status(304);
          return undefined;
        }
      }
    }
    return toLayoutJson(layout);
  }
}
