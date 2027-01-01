import { type DynamicModule, Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export const DB = Symbol('DB');
const POOL = Symbol('PG_POOL');

export type Database<S extends Record<string, unknown>> = NodePgDatabase<S>;

@Global()
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: pg.Pool) {}

  static forRoot<S extends Record<string, unknown>>(opts: { url: string; schema: S }): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        { provide: POOL, useFactory: () => new pg.Pool({ connectionString: opts.url }) },
        { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => drizzle(pool, { schema: opts.schema }) },
      ],
      exports: [DB],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
