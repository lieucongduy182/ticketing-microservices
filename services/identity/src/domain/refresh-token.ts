import { Entity } from '@ticketing/ddd';

export class RefreshToken extends Entity {
  constructor(
    id: string,
    readonly userId: string,
    readonly tokenHash: string,
    readonly expiresAt: Date,
    public revokedAt: Date | null = null,
  ) {
    super(id);
  }

  isActive(now: Date): boolean {
    return this.revokedAt === null && this.expiresAt.getTime() > now.getTime();
  }

  revoke(now: Date): void {
    this.revokedAt ??= now;
  }
}
