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
import { RefreshToken } from '../src/domain/refresh-token.js';
import { User } from '../src/domain/user.js';

// Repos copy on read and write, like a DB would, so a forgotten write fails the tests.
const cloneUser = (u: User) => User.restore(u);
const cloneToken = (t: RefreshToken) => new RefreshToken(t.id, t.userId, t.tokenHash, t.expiresAt, t.revokedAt);

export class InMemoryUsers implements UserRepository {
  readonly items: User[] = [];
  async findByEmail(e: Email) {
    const u = this.items.find((x) => x.email.value === e.value);
    return u ? cloneUser(u) : null;
  }
  async findById(id: string) {
    const u = this.items.find((x) => x.id === id);
    return u ? cloneUser(u) : null;
  }
  async insert(u: User) {
    if (this.items.some((x) => x.email.value === u.email.value)) throw conflict('Email already registered');
    this.items.push(cloneUser(u));
  }
}

export class InMemoryRefreshTokens implements RefreshTokenRepository {
  readonly items: RefreshToken[] = [];
  async insert(t: RefreshToken) {
    this.items.push(cloneToken(t));
  }
  async findByHash(h: string) {
    const t = this.items.find((x) => x.tokenHash === h);
    return t ? cloneToken(t) : null;
  }
  // No await between check and write: this is the atomicity a DB gives via UPDATE ... WHERE revoked_at IS NULL.
  async revokeIfActive(id: string, now: Date) {
    const t = this.items.find((x) => x.id === id);
    if (!t || t.revokedAt !== null) return false;
    t.revoke(now);
    return true;
  }
  async revokeAllForUser(userId: string, now: Date) {
    this.items.filter((t) => t.userId === userId).forEach((t) => t.revoke(now));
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
