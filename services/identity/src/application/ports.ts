import type { Email } from '../domain/email.js';
import type { RefreshToken } from '../domain/refresh-token.js';
import type { Role, User } from '../domain/user.js';

export interface UserRepository {
  findByEmail(e: Email): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  /** Throws `conflict` on a duplicate email. */
  insert(u: User): Promise<void>;
}

export interface RefreshTokenRepository {
  insert(t: RefreshToken): Promise<void>;
  findByHash(h: string): Promise<RefreshToken | null>;
  /** Conditional write (UPDATE ... WHERE revoked_at IS NULL): true only if this call revoked it. */
  revokeIfActive(id: string, now: Date): Promise<boolean>;
  revokeAllForUser(userId: string, now: Date): Promise<void>;
}

export interface PasswordHasher {
  hash(pw: string): Promise<string>;
  verify(hash: string, pw: string): Promise<boolean>;
}

export interface AccessTokenIssuer {
  issue(c: { sub: string; role: Role }): Promise<{ token: string; expiresInSeconds: number }>;
}

export interface OpaqueTokens {
  generate(): { raw: string; hash: string };
  hash(raw: string): string;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(): string;
}
