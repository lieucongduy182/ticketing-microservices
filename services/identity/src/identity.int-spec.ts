import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import type { INestApplication } from '@nestjs/common';
import { GRPC_LOADER_OPTIONS, protoFile } from '@ticketing/contracts';
import { bootstrapGrpcService } from '@ticketing/platform';
import { startPostgres, type TestPostgres } from '@ticketing/platform/testing';
import type { IdentityEnv } from './env.js';
import { IdentityModule } from './identity.module.js';

const migrationsFolder = fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url));
const KID = 'test-kid';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

type Call<Req, Res> = (req: Req, cb: (err: grpc.ServiceError | null, res: Res) => void) => void;
interface Tokens {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
  user: { id: string; email: string; role: string };
}

let pg: TestPostgres;
let app: INestApplication;
let httpPort: number;
let client: grpc.Client & Record<'register' | 'login' | 'refresh', Call<Record<string, string>, Tokens>> &
  Record<'getUser', Call<Record<string, string>, Tokens['user']>>;

const call = <T>(fn: Call<Record<string, string>, T>, req: Record<string, string>) =>
  new Promise<T>((resolve, reject) => fn.call(client, req, (err, res) => (err ? reject(err) : resolve(res))));

beforeAll(async () => {
  pg = await startPostgres({ migrationsFolder });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const grpcPort = await freePort();
  httpPort = await freePort();
  const env: IdentityEnv = {
    NODE_ENV: 'test',
    OTEL_SERVICE_NAME: 'identity-test',
    LOG_LEVEL: 'silent',
    HTTP_PORT: httpPort,
    GRPC_PORT: grpcPort,
    DATABASE_URL: pg.url,
    JWT_PRIVATE_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    JWT_KID: KID,
  };
  app = await bootstrapGrpcService({
    module: IdentityModule.forRoot(env),
    protoFiles: [protoFile('identity')],
    protoPackages: ['ticketing.identity.v1'],
  });
  const def = loadSync(protoFile('identity'), GRPC_LOADER_OPTIONS);
  const pkg = grpc.loadPackageDefinition(def) as unknown as {
    ticketing: { identity: { v1: { IdentityService: typeof grpc.Client } } };
  };
  client = new pkg.ticketing.identity.v1.IdentityService(
    `127.0.0.1:${grpcPort}`,
    grpc.credentials.createInsecure(),
  ) as typeof client;
});

afterAll(async () => {
  client?.close();
  await app?.close();
  await pg?.stop();
});

const creds = { email: 'Buyer@Example.com', password: 'correct horse battery 9' };

describe('identity service over gRPC', () => {
  it('registers, then logs in with the same credentials as a buyer', async () => {
    const registered = await call(client.register, creds);
    expect(registered.user.role).toBe('ROLE_BUYER');
    expect(registered.user.email).toBe('buyer@example.com');
    expect(new Date(registered.refreshExpiresAt).toISOString()).toBe(registered.refreshExpiresAt);

    const logged = await call(client.login, creds);
    expect(logged.user.role).toBe('ROLE_BUYER');
    expect(logged.accessToken.split('.')).toHaveLength(3);
  });

  it('rejects a bad password with UNAUTHENTICATED', async () => {
    await expect(call(client.login, { ...creds, password: 'wrong password 123' })).rejects.toMatchObject({
      code: grpc.status.UNAUTHENTICATED,
    });
  });

  it('rotates a refresh token', async () => {
    const first = await call(client.login, creds);
    const next = await call(client.refresh, { refreshToken: first.refreshToken });
    expect(next.refreshToken).not.toBe(first.refreshToken);
  });

  it('getUser returns the user by id; unknown id is NOT_FOUND', async () => {
    const { user } = await call(client.login, creds);
    const got = await call(client.getUser, { userId: user.id });
    expect(got).toMatchObject({ id: user.id, email: 'buyer@example.com', role: 'ROLE_BUYER' });
    await expect(
      call(client.getUser, { userId: '0190a000-0000-7000-8000-00000000ffff' }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('serves the public JWKS without private material, and health', async () => {
    const res = await fetch(`http://127.0.0.1:${httpPort}/.well-known/jwks.json`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: Record<string, unknown>[] };
    expect(body.keys[0]?.kid).toBe(KID);
    expect(body.keys[0]).not.toHaveProperty('d');
    expect((await fetch(`http://127.0.0.1:${httpPort}/healthz`)).status).toBe(200);
  });
});
