import { Controller, Get } from '@nestjs/common';
import { JoseAccessTokenIssuer } from '../../infrastructure/jose-access-token-issuer.js';

@Controller('.well-known')
export class JwksController {
  constructor(private readonly issuer: JoseAccessTokenIssuer) {}

  @Get('jwks.json')
  jwks() {
    return this.issuer.publicJwks();
  }
}
