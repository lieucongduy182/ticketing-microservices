import { Controller, Get, SetMetadata } from '@nestjs/common';

/** Marks a route as reachable without authentication; a service's auth guard reads this metadata. */
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

@Controller()
export class HealthController {
  @Public()
  @Get('healthz')
  check() {
    return { status: 'ok' };
  }
}
