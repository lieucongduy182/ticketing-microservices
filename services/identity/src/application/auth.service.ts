import { unauthorized } from '@ticketing/ddd';
import { Email } from '../domain/email.js';
import { assertPasswordPolicy } from '../domain/password-policy.js';
import { RefreshToken } from '../domain/refresh-token.js';
import { User } from '../domain/user.js';
import type {
  AccessTokenIssuer,
  Clock,
  IdGenerator,
  OpaqueTokens,
  PasswordHasher,
  RefreshTokenRepository,
  UserRepository,
} from './ports.js';

// Verified against when the email is unknown, so both login failures cost one hash. Must be a valid
// hash string for the real hasher (Task 8), or verify may throw/return early and reintroduce the timing gap.
const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$ZHVtbXlkdW1teWR1bW15$0000000000000000000000000000000000000000000';

export const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;

export interface AuthResult {
  accessToken: string;
  accessExpiresInSeconds: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: { id: string; email: string; role: User['role'] };
}

export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly refreshTokens: RefreshTokenRepository,
    private readonly hasher: PasswordHasher,
    private readonly issuer: AccessTokenIssuer,
    private readonly opaque: OpaqueTokens,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async register(p: { email: string; password: string }): Promise<AuthResult> {
    const email = Email.parse(p.email);
    assertPasswordPolicy(p.password);
    const user = User.register({
      id: this.ids.next(),
      email,
      passwordHash: await this.hasher.hash(p.password),
      now: this.clock.now(),
    });
    await this.users.insert(user);
    return this.issue(user);
  }

  async login(p: { email: string; password: string }): Promise<AuthResult> {
    const fail = () => unauthorized('Invalid email or password');
    let email: Email;
    try {
      email = Email.parse(p.email);
    } catch {
      throw fail();
    }
    const user = await this.users.findByEmail(email);
    const ok = await this.hasher.verify(user?.passwordHash ?? DUMMY_HASH, p.password);
    if (!user || !ok) throw fail();
    return this.issue(user);
  }

  async refresh(rawRefreshToken: string): Promise<AuthResult> {
    const fail = () => unauthorized('Invalid refresh token');
    const now = this.clock.now();
    const stored = await this.refreshTokens.findByHash(this.opaque.hash(rawRefreshToken));
    if (!stored) throw fail();
    if (stored.revokedAt !== null) {
      // A rotated token coming back means it leaked: kill the whole family.
      await this.refreshTokens.revokeAllForUser(stored.userId, now);
      throw fail();
    }
    if (!stored.isActive(now)) throw fail();
    const user = await this.users.findById(stored.userId);
    if (!user) throw fail();
    if (!(await this.refreshTokens.revokeIfActive(stored.id, now))) {
      await this.refreshTokens.revokeAllForUser(stored.userId, now);
      throw fail();
    }
    return this.issue(user);
  }

  async logout(rawRefreshToken: string): Promise<void> {
    const stored = await this.refreshTokens.findByHash(this.opaque.hash(rawRefreshToken));
    if (!stored) return;
    await this.refreshTokens.revokeIfActive(stored.id, this.clock.now());
  }

  private async issue(user: User): Promise<AuthResult> {
    const now = this.clock.now();
    const { raw, hash } = this.opaque.generate();
    const refreshExpiresAt = new Date(now.getTime() + REFRESH_TTL_MS);
    await this.refreshTokens.insert(new RefreshToken(this.ids.next(), user.id, hash, refreshExpiresAt));
    const access = await this.issuer.issue({ sub: user.id, role: user.role });
    return {
      accessToken: access.token,
      accessExpiresInSeconds: access.expiresInSeconds,
      refreshToken: raw,
      refreshExpiresAt,
      user: { id: user.id, email: user.email.value, role: user.role },
    };
  }
}
