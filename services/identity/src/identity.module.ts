import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule, DB, PlatformModule } from '@ticketing/platform';
import { AuthService } from './application/auth.service.js';
import type { IdentityEnv } from './env.js';
import { Argon2PasswordHasher } from './infrastructure/argon2-password-hasher.js';
import { CryptoOpaqueTokens } from './infrastructure/crypto-opaque-tokens.js';
import { schema, type IdentityDb } from './infrastructure/db/schema.js';
import { DrizzleRefreshTokenRepository } from './infrastructure/drizzle-refresh-token.repository.js';
import { DrizzleUserRepository } from './infrastructure/drizzle-user.repository.js';
import { JoseAccessTokenIssuer } from './infrastructure/jose-access-token-issuer.js';
import { SystemClock, UuidV7Generator } from './infrastructure/system-clock.js';
import { IdentityGrpcController } from './interface/grpc/identity.grpc-controller.js';
import { JwksController } from './interface/http/jwks.controller.js';

@Module({})
export class IdentityModule {
  static forRoot(env: IdentityEnv): DynamicModule {
    return {
      module: IdentityModule,
      imports: [PlatformModule.forRoot({ env }), DatabaseModule.forRoot({ url: env.DATABASE_URL, schema })],
      controllers: [IdentityGrpcController, JwksController],
      providers: [
        {
          provide: JoseAccessTokenIssuer,
          useFactory: () =>
            new JoseAccessTokenIssuer({ privateKeyPem: env.JWT_PRIVATE_KEY_PEM, kid: env.JWT_KID }),
        },
        {
          provide: AuthService,
          inject: [DB, JoseAccessTokenIssuer],
          useFactory: (db: IdentityDb, issuer: JoseAccessTokenIssuer) =>
            new AuthService(
              new DrizzleUserRepository(db),
              new DrizzleRefreshTokenRepository(db),
              new Argon2PasswordHasher(),
              issuer,
              new CryptoOpaqueTokens(),
              new SystemClock(),
              new UuidV7Generator(),
            ),
        },
      ],
    };
  }
}
