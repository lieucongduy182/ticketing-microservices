import { and, eq, isNull } from 'drizzle-orm';
import type { RefreshTokenRepository } from '../application/ports.js';
import { RefreshToken } from '../domain/refresh-token.js';
import { refreshTokens, type IdentityDb } from './db/schema.js';

export class DrizzleRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly db: IdentityDb) {}

  async insert(t: RefreshToken): Promise<void> {
    await this.db.insert(refreshTokens).values({
      id: t.id,
      userId: t.userId,
      tokenHash: t.tokenHash,
      expiresAt: t.expiresAt,
      revokedAt: t.revokedAt,
    });
  }

  async findByHash(h: string): Promise<RefreshToken | null> {
    const [r] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, h))
      .limit(1);
    return r ? new RefreshToken(r.id, r.userId, r.tokenHash, r.expiresAt, r.revokedAt) : null;
  }

  async revokeIfActive(id: string, now: Date): Promise<boolean> {
    const rows = await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.revokedAt)))
      .returning({ id: refreshTokens.id });
    return rows.length === 1;
  }

  async revokeAllForUser(userId: string, now: Date): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
  }
}
