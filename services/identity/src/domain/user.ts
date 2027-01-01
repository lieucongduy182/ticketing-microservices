import { AggregateRoot } from '@ticketing/ddd';
import type { Email } from './email.js';

export type Role = 'BUYER' | 'ADMIN';

export class User extends AggregateRoot {
  private constructor(
    id: string,
    readonly email: Email,
    readonly passwordHash: string,
    readonly role: Role,
    readonly createdAt: Date,
  ) {
    super(id);
  }

  static register(p: { id: string; email: Email; passwordHash: string; role?: Role; now: Date }): User {
    return new User(p.id, p.email, p.passwordHash, p.role ?? 'BUYER', p.now);
  }

  /** Rebuild from persistence (Task 8 mapper). */
  static restore(p: { id: string; email: Email; passwordHash: string; role: Role; createdAt: Date }): User {
    return new User(p.id, p.email, p.passwordHash, p.role, p.createdAt);
  }
}
