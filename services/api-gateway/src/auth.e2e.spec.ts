import { status, type ServiceError } from '@grpc/grpc-js';
import { type INestApplication, Logger } from '@nestjs/common';
import type { AuthTokens, IdentityServiceClient } from '@ticketing/contracts/identity/v1';
import { Role } from '@ticketing/contracts/identity/v1';
import { bootstrapHttpService, loadEnv } from '@ticketing/platform';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createServer } from 'node:net';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { AppModule } from './app.module.js';
import { IDENTITY_CLIENT } from './auth/auth.controller.js';
import { JWKS } from './auth/jwt-auth.guard.js';
import { gatewayEnvSchema } from './env.js';

const env = loadEnv(gatewayEnvSchema, {
  OTEL_SERVICE_NAME: 'api-gateway',
  HTTP_PORT: '0',
  LOG_LEVEL: 'silent',
});

const tokens: AuthTokens = {
  accessToken: 'access.jwt.value',
  accessExpiresInSeconds: 900,
  refreshToken: 'opaque-refresh',
  refreshExpiresAt: '2030-01-01T00:00:00.000Z',
  user: { id: 'u1', email: 'a@b.co', role: Role.ROLE_BUYER },
};

const start = (module: ReturnType<typeof AppModule.forRoot>) =>
  bootstrapHttpService({ module, corsOrigins: [] });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer().listen(0, () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });

const serviceError = (code: status, details: string) =>
  Object.assign(new Error(`${code} ${status[code]}: ${details}`), {
    code,
    details,
  }) as ServiceError;

const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }],
});
const accessToken = () =>
  new SignJWT({ role: 'BUYER' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('u1')
    .setIssuer('ticketing-identity')
    .setAudience('ticketing')
    .setExpirationTime('5m')
    .sign(privateKey);

beforeAll(() => Logger.overrideLogger(false));

describe('auth endpoints (stubbed identity client)', () => {
  let app: INestApplication;
  const identity = {
    register: vi.fn(),
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    getUser: vi.fn(),
  };

  beforeAll(async () => {
    app = await start(
      AppModule.forRoot(env, [
        { provide: IDENTITY_CLIENT, useValue: identity as unknown as IdentityServiceClient },
        { provide: JWKS, useValue: jwks },
      ]),
    );
  });
  afterAll(() => app.close());
  beforeEach(() => {
    vi.resetAllMocks();
    identity.login.mockReturnValue(of(tokens));
    identity.register.mockReturnValue(of(tokens));
    identity.refresh.mockReturnValue(of(tokens));
    identity.logout.mockReturnValue(of({}));
  });

  const cookiesOf = (res: request.Response) =>
    (res.headers['set-cookie'] as unknown as string[]).join('\n');

  it('login sets both httpOnly cookies and returns the user', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'a@b.co', password: 'password1' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: { id: 'u1', email: 'a@b.co', role: 'BUYER' } });
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies.find((c) => c.startsWith('access_token=access.jwt.value'))).toMatch(
      /Path=\/;.*HttpOnly; SameSite=Lax/,
    );
    expect(cookies.find((c) => c.startsWith('refresh_token=opaque-refresh'))).toMatch(
      /Path=\/auth;.*HttpOnly; SameSite=Strict/,
    );
    expect(cookiesOf(res)).not.toContain('Secure');
  });

  it('serves /healthz without a token', async () => {
    const res = await request(app.getHttpServer()).get('/healthz');
    expect(res.status).toBe(200);
  });

  it('register answers 201', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'a@b.co', password: 'password1' });
    expect(res.status).toBe(201);
    expect(res.headers['set-cookie']).toHaveLength(2);
  });

  it('rejects an invalid body with INVALID_ARGUMENT', async () => {
    const res = await request(app.getHttpServer()).post('/auth/login').send({ email: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGUMENT');
    expect(identity.login).not.toHaveBeenCalled();
  });

  it('maps a gRPC UNAUTHENTICATED from identity to 401', async () => {
    identity.login.mockReturnValue(
      throwError(() => serviceError(status.UNAUTHENTICATED, 'Invalid credentials')),
    );
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'a@b.co', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'Invalid credentials' },
    });
  });

  it('maps a stubbed gRPC UNAVAILABLE to 503', async () => {
    identity.login.mockReturnValue(
      throwError(() => serviceError(status.UNAVAILABLE, 'connect ECONNREFUSED')),
    );
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'a@b.co', password: 'password1' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UNAVAILABLE');
  });

  it('refresh reads the refresh cookie and rotates both cookies', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', 'refresh_token=old');
    expect(res.status).toBe(200);
    expect(identity.refresh).toHaveBeenCalledWith({ refreshToken: 'old' });
    expect(res.headers['set-cookie']).toHaveLength(2);
  });

  it('a rejected refresh clears both cookies; identity being down does not', async () => {
    identity.refresh.mockReturnValueOnce(throwError(() => serviceError(status.UNAUTHENTICATED, 'Invalid refresh token')));
    const rejected = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', 'refresh_token=dead');
    expect(rejected.status).toBe(401);
    expect(cookiesOf(rejected)).toMatch(/access_token=;/);
    expect(cookiesOf(rejected)).toMatch(/refresh_token=;.*Path=\/auth/);

    identity.refresh.mockReturnValueOnce(throwError(() => serviceError(status.UNAVAILABLE, 'down')));
    const down = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', 'refresh_token=alive');
    expect(down.status).toBe(503);
    expect(down.headers['set-cookie']).toBeUndefined();
  });

  it('refresh without a cookie is 401', async () => {
    const res = await request(app.getHttpServer()).post('/auth/refresh');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('logout revokes the token, clears both cookies and answers 204', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', 'refresh_token=old');
    expect(res.status).toBe(204);
    expect(identity.logout).toHaveBeenCalledWith({ refreshToken: 'old' });
    const cookies = cookiesOf(res);
    expect(cookies).toMatch(/access_token=;/);
    expect(cookies).toMatch(/refresh_token=;.*Path=\/auth/);
  });

  it('GET /auth/me without a token is 401 in the error envelope', async () => {
    const res = await request(app.getHttpServer()).get('/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('GET /auth/me returns id, email and role from identity', async () => {
    identity.getUser.mockReturnValue(of(tokens.user));
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${await accessToken()}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 'u1', email: 'a@b.co', role: 'BUYER' });
    expect(identity.getUser).toHaveBeenCalledWith({ userId: 'u1' });
  });

  it('GET /auth/me is not subject to the /auth throttle', async () => {
    identity.getUser.mockReturnValue(of(tokens.user));
    const token = await accessToken();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push(
        (await request(app.getHttpServer()).get('/auth/me').set('Authorization', `Bearer ${token}`))
          .status,
      );
    }
    expect(codes).toEqual(Array(12).fill(200));
  });

  it('GET /auth/me maps an unknown user (gRPC NOT_FOUND) to 404', async () => {
    identity.getUser.mockReturnValue(throwError(() => serviceError(status.NOT_FOUND, 'User not found')));
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${await accessToken()}`);
    expect(res.status).toBe(404);
  });

  it('logout still clears both cookies when identity is unavailable', async () => {
    identity.logout.mockReturnValue(throwError(() => serviceError(status.UNAVAILABLE, 'down')));
    const res = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', 'refresh_token=old');
    expect(res.status).toBe(503);
    expect(cookiesOf(res)).toMatch(/access_token=;/);
    expect(cookiesOf(res)).toMatch(/refresh_token=;.*Path=\/auth/);
  });
});

describe('COOKIE_SECURE', () => {
  const login = async (secure: 'true' | 'false') => {
    const stub = {
      login: () => of(tokens),
      logout: () => of({}),
    } as unknown as IdentityServiceClient;
    const app = await start(
      AppModule.forRoot({ ...env, COOKIE_SECURE: secure === 'true' }, [
        { provide: IDENTITY_CLIENT, useValue: stub },
      ]),
    );
    try {
      const body = { email: 'a@b.co', password: 'password1' };
      const res = await request(app.getHttpServer()).post('/auth/login').send(body);
      const out = await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Cookie', 'refresh_token=x');
      return [
        ...(res.headers['set-cookie'] as unknown as string[]),
        ...(out.headers['set-cookie'] as unknown as string[]),
      ];
    } finally {
      await app.close();
    }
  };

  it('"false" sets no Secure attribute', async () => {
    for (const c of await login('false')) expect(c).not.toMatch(/; Secure/);
  });

  it('"true" sets Secure on set and clear', async () => {
    const cookies = await login('true');
    expect(cookies).toHaveLength(4);
    for (const c of cookies) expect(c).toMatch(/; Secure/);
  });
});

describe('throttling', () => {
  it('allows 10 requests per minute per IP on an /auth endpoint, then 429', async () => {
    const app = await start(AppModule.forRoot(env));
    try {
      const codes: number[] = [];
      for (let i = 0; i < 11; i++) {
        codes.push(
          (await request(app.getHttpServer()).post('/auth/login').send({ email: 'x' })).status,
        );
      }
      expect(codes.slice(0, 10)).toEqual(Array(10).fill(400));
      expect(codes[10]).toBe(429);
    } finally {
      await app.close();
    }
  });
});

describe('real gRPC client against an unreachable identity', () => {
  it('POST /auth/login → 503 UNAVAILABLE', async () => {
    const port = await freePort();
    const app = await start(AppModule.forRoot({ ...env, IDENTITY_GRPC_URL: `localhost:${port}` }));
    try {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'a@b.co', password: 'password1' });
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: { code: 'UNAVAILABLE', message: 'Service unavailable' } });
    } finally {
      await app.close();
    }
  });
});
