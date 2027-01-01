import { conflict } from '@ticketing/ddd';
import type {
  AccessTokenIssuer,
  Clock,
  IdGenerator,
  OpaqueTokens,
  PasswordHasher,
  RefreshTokenRepository,
  UserRepository,
} from '../src/application/ports.js';
import type { Email } from '../src/domain/email.js';
import type { RefreshToken } from '../src/domain/refresh-token.js';
import type { User } from '../src/domain/user.js';

export class InMemoryUsers implements UserRepository {
  readonly items: User[] = [];
  async findByEmail(e: Email) {
    return this.items.find((u) => u.email.value === e.value) ?? null;
  }
  async findById(id: string) {
    return this.items.find((u) => u.id === id) ?? null;
  }
  async insert(u: User) {
    if (await this.findByEmail(u.email)) throw conflict('Email already registered');
    this.items.push(u);
  }
}

export class InMemoryRefreshTokens implements RefreshTokenRepository {
  readonly items: RefreshToken[] = [];
  async insert(t: RefreshToken) {
    this.items.push(t);
  }
  async findByHash(h: string) {
    return this.items.find((t) => t.tokenHash === h) ?? null;
  }
  async save() {}
  async revokeAllForUser(userId: string, now: Date) {
    this.items.filter((t) => t.userId === userId && t.revokedAt === null).forEach((t) => t.revoke(now));
  }
}

export const fakeHasher: PasswordHasher = {
  hash: async (pw) => `hash:${pw}`,
  verify: async (hash, pw) => hash === `hash:${pw}`,
};

export const fakeIssuer: AccessTokenIssuer = {
  issue: async ({ sub, role }) => ({ token: `access:${sub}:${role}`, expiresInSeconds: 900 }),
};

export class FakeOpaqueTokens implements OpaqueTokens {
  private n = 0;
  generate() {
    const raw = `raw-${++this.n}`;
    return { raw, hash: this.hash(raw) };
  }
  hash(raw: string) {
    return `sha:${raw}`;
  }
}

export class FakeClock implements Clock {
  constructor(private current = new Date('2027-01-01T00:00:00Z')) {}
  now() {
    return this.current;
  }
  advance(ms: number) {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class SeqIds implements IdGenerator {
  private n = 0;
  next() {
    return `id-${++this.n}`;
  }
}
