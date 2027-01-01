import { Controller, Get } from '@nestjs/common';
import { Public } from './public.decorator.js';

@Controller()
export class HealthController {
  @Public()
  @Get('healthz')
  check() {
    return { status: 'ok' };
  }
}
