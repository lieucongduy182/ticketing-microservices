import { DomainError } from '@ticketing/ddd';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeClock,
  FakeOpaqueTokens,
  InMemoryRefreshTokens,
  InMemoryUsers,
  SeqIds,
  fakeHasher,
  fakeIssuer,
} from '../../test/fakes.js';
import { AuthService, REFRESH_TTL_MS } from './auth.service.js';

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected rejection');
};

describe('AuthService', () => {
  let users: InMemoryUsers;
  let tokens: InMemoryRefreshTokens;
  let clock: FakeClock;
  let svc: AuthService;

  beforeEach(() => {
    users = new InMemoryUsers();
    tokens = new InMemoryRefreshTokens();
    clock = new FakeClock();
    svc = new AuthService(users, tokens, fakeHasher, fakeIssuer, new FakeOpaqueTokens(), clock, new SeqIds());
  });

  const register = () => svc.register({ email: 'a@x.com', password: 'password1' });

  it('register normalizes email, defaults role BUYER, returns tokens', async () => {
    const r = await svc.register({ email: ' Alice@X.com ', password: 'password1' });
    expect(users.items[0]!.email.value).toBe('alice@x.com');
    expect(users.items[0]!.role).toBe('BUYER');
    expect(r.user).toEqual({ id: 'id-1', email: 'alice@x.com', role: 'BUYER' });
    expect(r.accessToken).toBe('access:id-1:BUYER');
    expect(r.accessExpiresInSeconds).toBe(900);
    expect(r.refreshToken).toBe('raw-1');
    expect(r.refreshExpiresAt).toEqual(new Date(clock.now().getTime() + REFRESH_TTL_MS));
  });

  it('register rejects a short password and a duplicate email', async () => {
    expect((await codeOf(svc.register({ email: 'a@x.com', password: 'short' }))).code).toBe('VALIDATION');
    await register();
    expect((await codeOf(register())).code).toBe('CONFLICT');
  });

  it('login fails with the same message for unknown email and wrong password', async () => {
    await register();
    const unknown = await codeOf(svc.login({ email: 'nobody@x.com', password: 'password1' }));
    const wrong = await codeOf(svc.login({ email: 'a@x.com', password: 'wrong-password' }));
    expect(unknown).toEqual({ code: 'UNAUTHORIZED', message: 'Invalid email or password' });
    expect(wrong).toEqual(unknown);
  });

  it('login still runs a hash verify for an unknown email (no timing gap)', async () => {
    const verify = vi.spyOn(fakeHasher, 'verify');
    await codeOf(svc.login({ email: 'nobody@x.com', password: 'password1' }));
    expect(verify).toHaveBeenCalledTimes(1);
    verify.mockRestore();
  });

  it('login succeeds with correct credentials', async () => {
    await register();
    const r = await svc.login({ email: 'A@x.com', password: 'password1' });
    expect(r.user.email).toBe('a@x.com');
  });

  it('refresh rotates: new token differs, old is revoked', async () => {
    const first = await register();
    const next = await svc.refresh(first.refreshToken);
    expect(next.refreshToken).not.toBe(first.refreshToken);
    expect(tokens.items.find((t) => t.tokenHash === 'sha:raw-1')!.revokedAt).not.toBeNull();
    expect(tokens.items.find((t) => t.tokenHash === 'sha:raw-2')!.isActive(clock.now())).toBe(true);
  });

  it('reuse of a rotated token is rejected and revokes the newest token', async () => {
    const first = await register();
    const next = await svc.refresh(first.refreshToken);
    expect((await codeOf(svc.refresh(first.refreshToken))).code).toBe('UNAUTHORIZED');
    const newest = tokens.items.find((t) => t.tokenHash === `sha:${next.refreshToken}`)!;
    expect(newest.isActive(clock.now())).toBe(false);
  });

  it('concurrent refresh of the same token: exactly one wins', async () => {
    const first = await register();
    const results = await Promise.allSettled([svc.refresh(first.refreshToken), svc.refresh(first.refreshToken)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'UNAUTHORIZED', message: 'Invalid refresh token' });
  });

  it('refresh rejects unknown and expired tokens with one generic message', async () => {
    const first = await register();
    const unknown = await codeOf(svc.refresh('nope'));
    clock.advance(REFRESH_TTL_MS + 1);
    const expired = await codeOf(svc.refresh(first.refreshToken));
    expect(unknown).toEqual({ code: 'UNAUTHORIZED', message: 'Invalid refresh token' });
    expect(expired).toEqual(unknown);
  });

  it('getUser returns the stored user, and NOT_FOUND for an unknown id', async () => {
    const { user } = await register();
    expect(await svc.getUser(user.id)).toEqual({ id: user.id, email: 'a@x.com', role: 'BUYER' });
    expect(await codeOf(svc.getUser('missing'))).toEqual({ code: 'NOT_FOUND', message: 'User not found' });
  });

  it('logout revokes the token; unknown token resolves', async () => {
    const first = await register();
    await svc.logout(first.refreshToken);
    expect(tokens.items[0]!.isActive(clock.now())).toBe(false);
    await expect(svc.logout('nope')).resolves.toBeUndefined();
  });
});
