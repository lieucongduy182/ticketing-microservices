import {
  type DynamicModule,
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export const DB = Symbol('DB');
const POOL = Symbol('PG_POOL');

/** Idle clients emit 'error' through the pool when Postgres restarts; without a listener that crashes the process. */
export const createPool = (connectionString: string): pg.Pool => {
  const pool = new pg.Pool({ connectionString });
  pool.on('error', (err) => new Logger('PgPool').error(`Idle client error: ${err.message}`));
  return pool;
};

export type Database<S extends Record<string, unknown>> = NodePgDatabase<S>;

@Global()
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: pg.Pool) {}

  static forRoot<S extends Record<string, unknown>>(opts: { url: string; schema: S }): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        { provide: POOL, useFactory: () => createPool(opts.url) },
        { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => drizzle(pool, { schema: opts.schema }) },
      ],
      exports: [DB],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
