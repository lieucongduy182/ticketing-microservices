import { conflict } from '@ticketing/ddd';
import { eq } from 'drizzle-orm';
import type { UserRepository } from '../application/ports.js';
import { Email } from '../domain/email.js';
import { User } from '../domain/user.js';
import { users, type IdentityDb } from './db/schema.js';
import { isUniqueViolation } from './pg-errors.js';

export class DrizzleUserRepository implements UserRepository {
  constructor(private readonly db: IdentityDb) {}

  async findByEmail(e: Email): Promise<User | null> {
    return this.first(await this.db.select().from(users).where(eq(users.email, e.value)).limit(1));
  }

  async findById(id: string): Promise<User | null> {
    return this.first(await this.db.select().from(users).where(eq(users.id, id)).limit(1));
  }

  async insert(u: User): Promise<void> {
    try {
      await this.db.insert(users).values({
        id: u.id,
        email: u.email.value,
        passwordHash: u.passwordHash,
        role: u.role,
        createdAt: u.createdAt,
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('Email already registered');
      throw e;
    }
  }

  private first(rows: (typeof users.$inferSelect)[]): User | null {
    const r = rows[0];
    return r ? User.restore({ ...r, email: Email.parse(r.email) }) : null;
  }
}
