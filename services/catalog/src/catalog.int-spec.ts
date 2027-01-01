import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import type { INestApplication } from '@nestjs/common';
import type { Event, EventLayout, ListPublishedEventsResponse, ListVenuesResponse } from '@ticketing/contracts/catalog/v1';
import { GRPC_LOADER_OPTIONS, protoFile } from '@ticketing/contracts';
import { bootstrapGrpcService } from '@ticketing/platform';
import { startPostgres, type TestPostgres } from '@ticketing/platform/testing';
import { CatalogModule } from './catalog.module.js';
import type { CatalogEnv } from './env.js';

const migrationsFolder = fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

type Call<Req, Res> = (req: Req, cb: (err: grpc.ServiceError | null, res: Res) => void) => void;
type Rpc = Record<string, unknown>;
let pg: TestPostgres;
let app: INestApplication;
let client: grpc.Client &
  Record<'listVenues' | 'createEvent' | 'publishEvent' | 'listPublishedEvents' | 'getEvent' | 'getEventLayout', Call<Rpc, never>>;

const call = <T>(method: keyof typeof client & string, req: Rpc = {}) =>
  new Promise<T>((resolve, reject) =>
    (client[method] as Call<Rpc, T>).call(client, req, (err, res) => (err ? reject(err) : resolve(res))),
  );

const startsAt = () => new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

beforeAll(async () => {
  pg = await startPostgres({ migrationsFolder });
  // The seed script reads its config from the environment and runs on import.
  Object.assign(process.env, { OTEL_SERVICE_NAME: 'catalog-test', HTTP_PORT: '0', DATABASE_URL: pg.url });
  await import('./seed.js');

  const grpcPort = await freePort();
  const env: CatalogEnv = {
    NODE_ENV: 'test',
    OTEL_SERVICE_NAME: 'catalog-test',
    LOG_LEVEL: 'silent',
    HTTP_PORT: await freePort(),
    GRPC_PORT: grpcPort,
    DATABASE_URL: pg.url,
  };
  app = await bootstrapGrpcService({
    module: CatalogModule.forRoot(env),
    protoFiles: [protoFile('catalog')],
    protoPackages: ['ticketing.catalog.v1'],
  });
  const pkg = grpc.loadPackageDefinition(loadSync(protoFile('catalog'), GRPC_LOADER_OPTIONS)) as unknown as {
    ticketing: { catalog: { v1: { CatalogService: typeof grpc.Client } } };
  };
  client = new pkg.ticketing.catalog.v1.CatalogService(
    `127.0.0.1:${grpcPort}`,
    grpc.credentials.createInsecure(),
  ) as typeof client;
});

afterAll(async () => {
  client?.close();
  await app?.close();
  await pg?.stop();
});

describe('catalog service over gRPC, after the seed', () => {
  it('lists the seeded published event', async () => {
    const { events } = await call<ListPublishedEventsResponse>('listPublishedEvents');
    expect(events.map((e) => e.name)).toContain('Demo Night');
  });

  it('serves the demo layout with string prices', async () => {
    const { events } = await call<ListPublishedEventsResponse>('listPublishedEvents');
    const demo = events.find((e) => e.name === 'Demo Night')!;
    const layout = await call<EventLayout>('getEventLayout', { eventId: demo.id });
    expect(layout.sections).toHaveLength(9);
    const s101 = layout.sections.find((s) => s.code === '101')!;
    expect(s101.seats).toHaveLength(112);
    expect(s101.priceVnd).toBe('2500000');
    expect(layout.sections.reduce((n, s) => n + s.seats.length, 0)).toBe(1008);
  });

  it('keeps a draft without prices: empty prices, DRAFT, hidden from the public, unpriced in the layout', async () => {
    const { venues } = await call<ListVenuesResponse>('listVenues');
    const draft = await call<Event>('createEvent', { venueId: venues[0]!.id, name: 'Empty Draft', startsAt: startsAt(), prices: [] });
    const fetched = await call<Event>('getEvent', { eventId: draft.id, includeDraft: true });
    expect(fetched.prices).toEqual([]);
    expect(fetched.status).toBe('EVENT_STATUS_DRAFT');

    await expect(call('getEvent', { eventId: draft.id })).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
    const layout = await call<EventLayout>('getEventLayout', { eventId: draft.id, includeDraft: true });
    expect(layout.sections.every((s) => s.priceVnd == null)).toBe(true);

    const err = await call('publishEvent', { eventId: draft.id }).catch((e: grpc.ServiceError) => e);
    expect(err).toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    const details = JSON.parse(String((err as grpc.ServiceError).metadata.get('x-error-details')[0])) as {
      missingSections: string[];
    };
    expect([...details.missingSections].sort()).toEqual(
      ['101', '102', '103', '104', '105', '106', '201', '202', '203'],
    );
  });

  it('rejects bad input with INVALID_ARGUMENT and an unknown venue with NOT_FOUND', async () => {
    const { venues } = await call<ListVenuesResponse>('listVenues');
    await expect(
      call('createEvent', { venueId: venues[0]!.id, name: 'Bad Date', startsAt: 'not-a-date', prices: [] }),
    ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    await expect(
      call('createEvent', { venueId: 'nope', name: 'Ghost', startsAt: startsAt(), prices: [] }),
    ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    await expect(
      call('createEvent', { venueId: venues[0]!.id, name: 'No Offset', startsAt: '2027-03-01T10:00:00', prices: [] }),
    ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    await expect(
      call('createEvent', { venueId: randomUUID(), name: 'Ghost', startsAt: startsAt(), prices: [] }),
    ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
  });

  it('publishes exactly once under concurrency', async () => {
    const { venues } = await call<ListVenuesResponse>('listVenues');
    const venueId = venues[0]!.id;
    const unpriced = await call<Event>('createEvent', { venueId, name: 'Race', startsAt: startsAt(), prices: [] });
    const { sections } = await call<EventLayout>('getEventLayout', { eventId: unpriced.id, includeDraft: true });
    const draft = await call<Event>('createEvent', {
      venueId,
      name: 'Race priced',
      startsAt: startsAt(),
      prices: sections.map((s) => ({ sectionId: s.id, priceVnd: '1000000' })),
    });

    const results = await Promise.allSettled([
      call<Event>('publishEvent', { eventId: draft.id }),
      call<Event>('publishEvent', { eventId: draft.id }),
    ]);
    const won = results.filter((r): r is PromiseFulfilledResult<Event> => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.reason).toMatchObject({ code: grpc.status.ALREADY_EXISTS });

    const stored = await call<Event>('getEvent', { eventId: draft.id });
    expect(stored.publishedAt).toBe(won[0]!.value.publishedAt);
  });
});
