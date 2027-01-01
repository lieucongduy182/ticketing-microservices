import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
} from 'jose';
import { Public } from '@ticketing/platform';
import { Roles } from './decorators.js';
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
  o: {
    key?: CryptoKey;
    kid?: string;
    aud?: string;
    iss?: string;
    exp?: string | number;
    role?: string;
  } = {},
) =>
  new SignJWT({ role: o.role ?? 'BUYER' })
    .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' })
    .setSubject('user-1')
    .setIssuer(o.iss ?? ISS)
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
    ['wrong issuer', () => sign({ iss: 'someone-else' })],
    [
      'HS256 signed with a secret',
      () =>
        new SignJWT({ role: 'ADMIN' })
          .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
          .setSubject('user-1')
          .setIssuer(ISS)
          .setAudience(AUD)
          .setExpirationTime('5m')
          .sign(new TextEncoder().encode('0123456789abcdef0123456789abcdef')),
    ],
    [
      'no exp claim',
      () =>
        new SignJWT({ role: 'ADMIN' })
          .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
          .setSubject('user-1')
          .setIssuer(ISS)
          .setAudience(AUD)
          .sign(privateKey),
    ],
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

  it('sets req.user on a @Public route when the token is valid', async () => {
    const req: Record<string, unknown> = bearer(await sign({ role: 'ADMIN' }));
    await expect(guard.canActivate(contextFor('open', req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'user-1', role: 'ADMIN' });
  });

  it.each([
    ['an invalid token', () => guard],
    [
      'an unreachable JWKS',
      () =>
        new JwtAuthGuard(new Reflector(), async () => {
          throw new TypeError('fetch failed');
        }),
    ],
  ])('lets a @Public route through as anonymous with %s', async (name, make) => {
    const token = name === 'an invalid token' ? await sign({ key: otherKey }) : await sign();
    const req: Record<string, unknown> = bearer(token);
    await expect(make().canActivate(contextFor('open', req))).resolves.toBe(true);
    expect(req.user).toBeUndefined();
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

  it.each([
    ['a network failure (TypeError)', () => new TypeError('fetch failed')],
    ['a JWKS timeout', () => new errors.JWKSTimeout()],
    [
      'a non-200 JWKS response',
      () => new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response'),
    ],
  ])('answers 503, not 401, when the keys cannot be fetched: %s', async (_name, fail) => {
    const broken = new JwtAuthGuard(new Reflector(), async () => {
      throw fail();
    });
    await expect(
      broken.canActivate(contextFor('protected', bearer(await sign()))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
