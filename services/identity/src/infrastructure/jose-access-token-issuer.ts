import { createPublicKey } from 'node:crypto';
import { exportJWK, importPKCS8, type JSONWebKeySet, type CryptoKey, SignJWT } from 'jose';
import type { AccessTokenIssuer } from '../application/ports.js';
import type { Role } from '../domain/user.js';

const ALG = 'RS256';
export const ISSUER = 'ticketing-identity';
export const AUDIENCE = 'ticketing';

export class JoseAccessTokenIssuer implements AccessTokenIssuer {
  private key?: Promise<CryptoKey>;

  constructor(private readonly opts: { privateKeyPem: string; kid: string; ttlSeconds?: number }) {}

  async issue(c: {
    sub: string;
    role: Role;
  }): Promise<{ token: string; expiresInSeconds: number }> {
    const expiresInSeconds = this.opts.ttlSeconds ?? 900;
    const token = await new SignJWT({ role: c.role })
      .setProtectedHeader({ alg: ALG, kid: this.opts.kid })
      .setSubject(c.sub)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${expiresInSeconds}s`)
      .sign(await (this.key ??= importPKCS8(this.opts.privateKeyPem, ALG)));
    return { token, expiresInSeconds };
  }

  async publicJwks(): Promise<JSONWebKeySet> {
    const jwk = await exportJWK(createPublicKey(this.opts.privateKeyPem));
    return { keys: [{ ...jwk, kid: this.opts.kid, alg: ALG, use: 'sig' }] };
  }
}
