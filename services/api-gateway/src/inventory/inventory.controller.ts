import { Metadata } from '@grpc/grpc-js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  InternalServerErrorException,
  Param,
  Post,
} from '@nestjs/common';
import type { Hold, InventoryServiceClient } from '@ticketing/contracts/inventory/v1';
import { Public, ZodValidationPipe } from '@ticketing/platform';
import { firstValueFrom } from 'rxjs';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { uuidParam } from '../catalog/dto.js';
import { type HoldSeatsBody, holdSeatsBody } from './dto.js';
import { toAvailabilityJson, toHoldJson } from './mappers.js';

export const INVENTORY_CLIENT = Symbol('INVENTORY_CLIENT');

const asUser = (user: AuthUser) => {
  const metadata = new Metadata();
  metadata.set('x-user-id', user.id);
  return metadata;
};

// proto3 message fields are optional on the wire; a reply without one is an inventory bug.
const requireHold = (res: { hold?: Hold }): Hold => {
  if (!res.hold) throw new InternalServerErrorException('Inventory returned no hold');
  return res.hold;
};

const idParam = new ZodValidationPipe(uuidParam);

@Controller()
export class InventoryController {
  constructor(@Inject(INVENTORY_CLIENT) private readonly inventory: InventoryServiceClient) {}

  @Public()
  @Get('events/:id/availability')
  @Header('Cache-Control', 'no-store')
  async availability(@Param('id', idParam) id: string) {
    return toAvailabilityJson(await firstValueFrom(this.inventory.getAvailability({ eventId: id })));
  }

  @Post('events/:id/holds')
  async hold(
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(holdSeatsBody)) body: HoldSeatsBody,
    @CurrentUser() user: AuthUser,
  ) {
    const res = await firstValueFrom(this.inventory.holdSeats({ eventId: id, ...body }, asUser(user)));
    return toHoldJson(requireHold(res));
  }

  // 404 (no active hold) is the normal answer; the web asks on every page load.
  @Get('events/:id/holds/me')
  async myHold(@Param('id', idParam) id: string, @CurrentUser() user: AuthUser) {
    const res = await firstValueFrom(this.inventory.getMyHold({ eventId: id }, asUser(user)));
    return toHoldJson(requireHold(res));
  }

  @Delete('holds/:id')
  @HttpCode(204)
  async release(@Param('id', idParam) id: string, @CurrentUser() user: AuthUser) {
    await firstValueFrom(this.inventory.releaseHold({ holdId: id }, asUser(user)));
  }
}
