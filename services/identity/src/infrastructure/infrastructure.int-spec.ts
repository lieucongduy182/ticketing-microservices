import { fileURLToPath } from 'node:url';
import {
  exportPKCS8,
  createLocalJWKSet,
  decodeProtectedHeader,
  generateKeyPair,
  jwtVerify,
} from 'jose';
import { DomainError } from '@ticketing/ddd';
import { startPostgres, type TestPostgres } from '@ticketing/platform/testing';
import { DUMMY_HASH } from '../application/auth.service.js';
import { Email } from '../domain/email.js';
import { RefreshToken } from '../domain/refresh-token.js';
import { User } from '../domain/user.js';
import { Argon2PasswordHasher } from './argon2-password-hasher.js';
import { CryptoOpaqueTokens } from './crypto-opaque-tokens.js';
import { DrizzleRefreshTokenRepository } from './drizzle-refresh-token.repository.js';
import { DrizzleUserRepository } from './drizzle-user.repository.js';
import { JoseAccessTokenIssuer } from './jose-access-token-issuer.js';

const migrationsFolder = fileURLToPath(new URL('./db/migrations', import.meta.url));
const now = new Date('2027-01-01T00:00:00Z');
const later = new Date('2027-01-08T00:00:00Z');

let pg: TestPostgres;
let users: DrizzleUserRepository;
let tokens: DrizzleRefreshTokenRepository;
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const newUser = (email: string) =>
  User.register({ id: uuid(), email: Email.parse(email), passwordHash: 'h', now });
const newToken = (userId: string, hash = `hash-${uuid()}`) =>
  new RefreshToken(uuid(), userId, hash, later);

beforeAll(async () => {
  pg = await startPostgres({ migrationsFolder });
  users = new DrizzleUserRepository(pg.db);
  tokens = new DrizzleRefreshTokenRepository(pg.db);
});
afterAll(() => pg.stop());

describe('DrizzleUserRepository', () => {
  it('round-trips a user by email and id', async () => {
    const u = newUser('round@x.com');
    await users.insert(u);
    const byEmail = await users.findByEmail(Email.parse('ROUND@x.com'));
    expect(byEmail).toMatchObject({ id: u.id, role: 'BUYER', passwordHash: 'h' });
    expect(byEmail?.email.value).toBe('round@x.com');
    expect(byEmail?.createdAt).toEqual(now);
    expect((await users.findById(u.id))?.id).toBe(u.id);
    expect(await users.findById(uuid())).toBeNull();
  });

  it('lets exactly one of two concurrent inserts of the same email win, the other gets CONFLICT', async () => {
    const results = await Promise.allSettled([
      users.insert(newUser('A@x.com')),
      users.insert(newUser('a@x.com')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(DomainError);
    expect(rejected[0]!.reason).toMatchObject({ code: 'CONFLICT' });
  });
});

describe('DrizzleRefreshTokenRepository', () => {
  it('round-trips a token by hash', async () => {
    const u = newUser('tok@x.com');
    await users.insert(u);
    const t = newToken(u.id, 'the-hash');
    await tokens.insert(t);
    const found = await tokens.findByHash('the-hash');
    expect(found).toMatchObject({ id: t.id, userId: u.id, revokedAt: null });
    expect(found?.expiresAt).toEqual(later);
    expect(await tokens.findByHash('nope')).toBeNull();
  });

  it('revokeIfActive is atomic: of two concurrent calls exactly one returns true', async () => {
    const u = newUser('race@x.com');
    await users.insert(u);
    const t = newToken(u.id);
    await tokens.insert(t);
    const results = await Promise.all([
      tokens.revokeIfActive(t.id, now),
      tokens.revokeIfActive(t.id, now),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await tokens.findByHash(t.tokenHash))?.revokedAt).toEqual(now);
    expect(await tokens.revokeIfActive(t.id, later)).toBe(false);
  });

  it('revokeAllForUser revokes only active tokens of that user', async () => {
    const a = newUser('a-all@x.com');
    const b = newUser('b-all@x.com');
    await users.insert(a);
    await users.insert(b);
    const a1 = newToken(a.id);
    const a2 = newToken(a.id);
    const b1 = newToken(b.id);
    for (const t of [a1, a2, b1]) await tokens.insert(t);
    await tokens.revokeIfActive(a1.id, new Date('2026-12-31T00:00:00Z'));

    await tokens.revokeAllForUser(a.id, now);

    expect((await tokens.findByHash(a1.tokenHash))?.revokedAt).toEqual(
      new Date('2026-12-31T00:00:00Z'),
    );
    expect((await tokens.findByHash(a2.tokenHash))?.revokedAt).toEqual(now);
    expect((await tokens.findByHash(b1.tokenHash))?.revokedAt).toBeNull();
  });
});

describe('JoseAccessTokenIssuer', () => {
  it('issues an RS256 JWT verifiable with the published JWKS', async () => {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    const issuer = new JoseAccessTokenIssuer({
      privateKeyPem: await exportPKCS8(privateKey),
      kid: 'k1',
    });
    const { token, expiresInSeconds } = await issuer.issue({ sub: 'user-1', role: 'ADMIN' });
    expect(expiresInSeconds).toBe(900);

    const jwks = createLocalJWKSet(await issuer.publicJwks());
    const { payload, protectedHeader } = await jwtVerify(token, jwks, {
      issuer: 'ticketing-identity',
      audience: 'ticketing',
    });
    expect(payload).toMatchObject({
      sub: 'user-1',
      role: 'ADMIN',
      iss: 'ticketing-identity',
      aud: 'ticketing',
    });
    expect(payload.exp! - payload.iat!).toBe(900);
    expect(protectedHeader).toMatchObject({ alg: 'RS256', kid: 'k1' });
    expect(decodeProtectedHeader(token).kid).toBe('k1');
    expect(JSON.stringify(await issuer.publicJwks())).not.toContain('"d"');
  });
});

describe('Argon2PasswordHasher', () => {
  const hasher = new Argon2PasswordHasher();

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('pw123456');
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await hasher.verify(hash, 'pw123456')).toBe(true);
    expect(await hasher.verify(hash, 'wrong-pw')).toBe(false);
  });

  it('verifies against DUMMY_HASH without throwing', async () => {
    await expect(hasher.verify(DUMMY_HASH, 'anything')).resolves.toBe(false);
  });

  it('DUMMY_HASH uses the current hasher parameters, so unknown-email logins cost the same', async () => {
    const params = (h: string) => h.split('$').slice(1, 4).join('$');
    expect(params(DUMMY_HASH)).toBe(params(await hasher.hash('x')));
  });
});

describe('CryptoOpaqueTokens', () => {
  const t = new CryptoOpaqueTokens();

  it('generates unique base64url tokens whose hash is SHA-256 hex', () => {
    const a = t.generate();
    expect(a.raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.hash(a.raw)).toBe(a.hash);
    expect(t.generate().raw).not.toBe(a.raw);
  });
});
