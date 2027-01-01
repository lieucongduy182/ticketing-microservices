import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { loadEnv, runMigrations } from '@ticketing/platform';
import { Email } from './domain/email.js';
import { User } from './domain/user.js';
import { Argon2PasswordHasher } from './infrastructure/argon2-password-hasher.js';
import { DrizzleUserRepository } from './infrastructure/drizzle-user.repository.js';
import { SystemClock, UuidV7Generator } from './infrastructure/system-clock.js';
import { identityEnvSchema } from './env.js';

const env = loadEnv(identityEnvSchema);
const { SEED_ADMIN_EMAIL: rawEmail, SEED_ADMIN_PASSWORD: password } = env;
if (!rawEmail || !password) throw new Error('SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required');

await runMigrations(env.DATABASE_URL, fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url)));
const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
try {
  const users = new DrizzleUserRepository(drizzle(pool));
  const email = Email.parse(rawEmail);
  if (await users.findByEmail(email)) {
    console.log(`Admin ${email.value} already exists`);
  } else {
    await users.insert(
      User.register({
        id: new UuidV7Generator().next(),
        email,
        passwordHash: await new Argon2PasswordHasher().hash(password),
        role: 'ADMIN',
        now: new SystemClock().now(),
      }),
    );
    console.log(`Admin ${email.value} created`);
  }
} finally {
  await pool.end();
}
