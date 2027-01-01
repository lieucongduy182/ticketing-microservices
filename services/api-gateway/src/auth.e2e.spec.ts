import { status, type ServiceError } from '@grpc/grpc-js';
import { type INestApplication, Logger } from '@nestjs/common';
import type { AuthTokens, IdentityServiceClient } from '@ticketing/contracts/identity/v1';
import { Role } from '@ticketing/contracts/identity/v1';
import { bootstrapHttpService, loadEnv } from '@ticketing/platform';
import { createServer } from 'node:net';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { AppModule } from './app.module.js';
import { IDENTITY_CLIENT } from './auth/auth.controller.js';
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

beforeAll(() => Logger.overrideLogger(false));

describe('auth endpoints (stubbed identity client)', () => {
  let app: INestApplication;
  const identity = {
    register: vi.fn(),
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
  };

  beforeAll(async () => {
    app = await start(
      AppModule.forRoot(env, [
        { provide: IDENTITY_CLIENT, useValue: identity as unknown as IdentityServiceClient },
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

  it('rate-limits /auth/* at 10 requests per minute per IP', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push(
        (await request(app.getHttpServer()).post('/auth/login').send({ email: 'x' })).status,
      );
    }
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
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
