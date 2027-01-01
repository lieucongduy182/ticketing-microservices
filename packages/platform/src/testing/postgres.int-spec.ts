import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { startPostgres } from './postgres.js';

const migrationsFolder = fileURLToPath(new URL('./__fixtures__/migrations', import.meta.url));

describe('startPostgres', () => {
  it('starts a migrated database and stops it', async () => {
    const pg_ = await startPostgres({ migrationsFolder });
    await pg_.db.execute(sql`insert into t values (1)`);
    const res = await pg_.db.execute(sql`select count(*)::int as n from t`);
    expect(res.rows[0]).toEqual({ n: 1 });

    await pg_.stop();
    const client = new pg.Client({ connectionString: pg_.url, connectionTimeoutMillis: 3000 });
    client.on('error', () => undefined);
    await expect(client.connect()).rejects.toThrow();
  });
});
