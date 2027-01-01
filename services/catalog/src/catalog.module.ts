import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule, DB, PlatformModule, SystemClock, UuidV7Generator } from '@ticketing/platform';
import { CatalogService } from './application/catalog.service.js';
import type { CatalogEnv } from './env.js';
import { type CatalogDb, schema } from './infrastructure/db/schema.js';
import { DrizzleEventRepository } from './infrastructure/drizzle-event.repository.js';
import { DrizzleLayoutQuery } from './infrastructure/drizzle-layout.query.js';
import { DrizzleVenueRepository } from './infrastructure/drizzle-venue.repository.js';
import { CatalogGrpcController } from './interface/grpc/catalog.grpc-controller.js';

@Module({})
export class CatalogModule {
  static forRoot(env: CatalogEnv): DynamicModule {
    return {
      module: CatalogModule,
      imports: [PlatformModule.forRoot({ env }), DatabaseModule.forRoot({ url: env.DATABASE_URL, schema })],
      controllers: [CatalogGrpcController],
      providers: [
        {
          provide: CatalogService,
          inject: [DB],
          useFactory: (db: CatalogDb) =>
            new CatalogService(
              new DrizzleVenueRepository(db),
              new DrizzleEventRepository(db),
              new DrizzleLayoutQuery(db),
              new UuidV7Generator(),
              new SystemClock(),
            ),
        },
      ],
    };
  }
}
