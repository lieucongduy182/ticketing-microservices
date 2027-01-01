import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { runMigrations } from '../migrate.js';

export interface TestPostgres {
  url: string;
  db: NodePgDatabase;
  stop(): Promise<void>;
}

export async function startPostgres(opts: { migrationsFolder: string }): Promise<TestPostgres> {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const url = container.getConnectionUri();
  try {
    await runMigrations(url, opts.migrationsFolder);
  } catch (e) {
    await container.stop();
    throw e;
  }
  const pool = new pg.Pool({ connectionString: url });
  return {
    url,
    db: drizzle(pool),
    stop: async () => {
      await pool.end();
      await container.stop();
    },
  };
}
