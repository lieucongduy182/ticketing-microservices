import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { Public, Roles } from './decorators.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const ISS = 'ticketing-identity';
const AUD = 'ticketing';

class Routes {
  protected() {}
  @Public() open() {}
  @Roles('ADMIN') adminOnly() {}
}

const { publicKey, privateKey } = await generateKeyPair('RS256');
const { privateKey: otherKey } = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }],
});
const guard = new JwtAuthGuard(new Reflector(), jwks);

const sign = (
  o: { key?: CryptoKey; kid?: string; aud?: string; exp?: string | number; role?: string } = {},
) =>
  new SignJWT({ role: o.role ?? 'BUYER' })
    .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' })
    .setSubject('user-1')
    .setIssuer(ISS)
    .setAudience(o.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '5m')
    .sign(o.key ?? privateKey);

const contextFor = (handler: keyof Routes, req: object): ExecutionContext =>
  ({
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext;

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` }, cookies: {} });

describe('JwtAuthGuard', () => {
  it('accepts a valid bearer token and sets req.user', async () => {
    const req: Record<string, unknown> = bearer(await sign());
    await expect(guard.canActivate(contextFor('protected', req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'user-1', role: 'BUYER' });
  });

  it('accepts a token from the access_token cookie', async () => {
    const req: Record<string, unknown> = { headers: {}, cookies: { access_token: await sign() } };
    await expect(guard.canActivate(contextFor('protected', req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'user-1', role: 'BUYER' });
  });

  it('rejects a request without a token', async () => {
    await expect(
      guard.canActivate(contextFor('protected', { headers: {}, cookies: {} })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([
    ['expired', () => sign({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ['tampered signature', () => sign({ key: otherKey })],
    ['unknown kid', () => sign({ kid: 'nope' })],
    ['wrong audience', () => sign({ aud: 'someone-else' })],
    ['malformed', async () => 'not.a.jwt'],
  ])('rejects %s with 401', async (_name, make) => {
    await expect(
      guard.canActivate(contextFor('protected', bearer(await make()))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lets a @Public route through without a token', async () => {
    await expect(guard.canActivate(contextFor('open', { headers: {}, cookies: {} }))).resolves.toBe(
      true,
    );
  });

  it('rejects a BUYER on a @Roles("ADMIN") route with 403', async () => {
    await expect(
      guard.canActivate(contextFor('adminOnly', bearer(await sign()))),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('admits an ADMIN on a @Roles("ADMIN") route', async () => {
    await expect(
      guard.canActivate(contextFor('adminOnly', bearer(await sign({ role: 'ADMIN' })))),
    ).resolves.toBe(true);
  });
});
