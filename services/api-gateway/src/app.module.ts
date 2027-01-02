import { type DynamicModule, Module, type Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { protoFile } from '@ticketing/contracts';
import { GrpcClientsModule, grpcServiceProvider, PlatformModule } from '@ticketing/platform';
import { createRemoteJWKSet } from 'jose';
import { AuthController, IDENTITY_CLIENT } from './auth/auth.controller.js';
import { JWKS, JwtAuthGuard } from './auth/jwt-auth.guard.js';
import { AdminCatalogController } from './catalog/admin-catalog.controller.js';
import { CATALOG_CLIENT, CatalogController } from './catalog/catalog.controller.js';
import type { GatewayEnv } from './env.js';
import { INVENTORY_CLIENT, InventoryController } from './inventory/inventory.controller.js';

const IDENTITY_GRPC = 'IDENTITY_GRPC';
const CATALOG_GRPC = 'CATALOG_GRPC';
const INVENTORY_GRPC = 'INVENTORY_GRPC';

@Module({})
export class AppModule {
  /** `overrides` replace same-token providers (tests inject a stub client or a local JWKS). */
  static forRoot(env: GatewayEnv, overrides: Provider[] = []): DynamicModule {
    return {
      module: AppModule,
      imports: [
        PlatformModule.forRoot({ env }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }]),
        GrpcClientsModule.register([
          {
            name: IDENTITY_GRPC,
            protoPackage: 'ticketing.identity.v1',
            protoFile: protoFile('identity'),
            url: env.IDENTITY_GRPC_URL,
          },
          {
            name: CATALOG_GRPC,
            protoPackage: 'ticketing.catalog.v1',
            protoFile: protoFile('catalog'),
            url: env.CATALOG_GRPC_URL,
          },
          {
            name: INVENTORY_GRPC,
            protoPackage: 'ticketing.inventory.v1',
            protoFile: protoFile('inventory'),
            url: env.INVENTORY_GRPC_URL,
          },
        ]),
      ],
      controllers: [AuthController, CatalogController, AdminCatalogController, InventoryController],
      providers: [
        grpcServiceProvider(IDENTITY_CLIENT, IDENTITY_GRPC, 'IdentityService'),
        grpcServiceProvider(CATALOG_CLIENT, CATALOG_GRPC, 'CatalogService'),
        grpcServiceProvider(INVENTORY_CLIENT, INVENTORY_GRPC, 'InventoryService'),
        { provide: JWKS, useFactory: () => createRemoteJWKSet(new URL(env.IDENTITY_JWKS_URL)) },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        ...overrides,
      ],
    };
  }
}
