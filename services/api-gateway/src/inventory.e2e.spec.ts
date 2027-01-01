import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { type INestApplication, Logger } from '@nestjs/common';
import { type InventoryServiceClient, SeatStatus } from '@ticketing/contracts/inventory/v1';
import { bootstrapHttpService, loadEnv } from '@ticketing/platform';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { AppModule } from './app.module.js';
import { JWKS } from './auth/jwt-auth.guard.js';
import { INVENTORY_CLIENT } from './inventory/inventory.controller.js';
import { gatewayEnvSchema } from './env.js';

const env = loadEnv(gatewayEnvSchema, {
  OTEL_SERVICE_NAME: 'api-gateway',
  HTTP_PORT: '0',
  LOG_LEVEL: 'silent',
});

const EVENT_ID = '0190a000-0000-7000-8000-000000000001';
const SEAT_1 = '0190a000-0000-7000-8000-0000000000a1';
const SEAT_2 = '0190a000-0000-7000-8000-0000000000a2';
const SEAT_3 = '0190a000-0000-7000-8000-0000000000a3';
const HOLD_ID = '0190a000-0000-7000-8000-0000000000b1';
const KEY = '0190a000-0000-7000-8000-0000000000c1';
const protoHold = {
  id: HOLD_ID,
  eventId: EVENT_ID,
  seatIds: [SEAT_1, SEAT_2],
  expiresAt: '2027-03-01T12:10:00.000Z',
  ttlSeconds: 600,
};

const grpcError = (code: status, details: string, meta?: Record<string, string>) => {
  const metadata = new Metadata();
  for (const [k, v] of Object.entries(meta ?? {})) metadata.set(k, v);
  return Object.assign(new Error(`${code} ${status[code]}: ${details}`), {
    code,
    details,
    metadata,
  }) as ServiceError;
};

const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }],
});
const buyerToken = () =>
  new SignJWT({ role: 'BUYER' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('user-1')
    .setIssuer('ticketing-identity')
    .setAudience('ticketing')
    .setExpirationTime('5m')
    .sign(privateKey);

beforeAll(() => Logger.overrideLogger(false));

describe('inventory routes (stubbed inventory client)', () => {
  let app: INestApplication;
  const inventory = {
    getAvailability: vi.fn(),
    holdSeats: vi.fn(),
    releaseHold: vi.fn(),
    getMyHold: vi.fn(),
  };

  beforeAll(async () => {
    app = await bootstrapHttpService({
      module: AppModule.forRoot(env, [
        { provide: INVENTORY_CLIENT, useValue: inventory as unknown as InventoryServiceClient },
        { provide: JWKS, useValue: jwks },
      ]),
      corsOrigins: [],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => vi.resetAllMocks());

  const http = () => request(app.getHttpServer());
  const auth = async () => `Bearer ${await buyerToken()}`;

  it('GET availability is public, no-store, and maps statuses to HELD/SOLD', async () => {
    inventory.getAvailability.mockReturnValue(
      of({
        seats: [
          { seatId: SEAT_1, status: SeatStatus.SEAT_STATUS_HELD },
          { seatId: SEAT_2, status: SeatStatus.SEAT_STATUS_SOLD },
        ],
      }),
    );
    const res = await http().get(`/events/${EVENT_ID}/availability`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      seats: [
        { seatId: SEAT_1, status: 'HELD' },
        { seatId: SEAT_2, status: 'SOLD' },
      ],
    });
    expect(inventory.getAvailability).toHaveBeenCalledWith({ eventId: EVENT_ID });
  });

  it('GET availability drops seats whose status is neither HELD nor SOLD', async () => {
    inventory.getAvailability.mockReturnValue(
      of({
        seats: [
          { seatId: SEAT_1, status: SeatStatus.SEAT_STATUS_UNSPECIFIED },
          { seatId: SEAT_2, status: SeatStatus.UNRECOGNIZED },
          { seatId: SEAT_3, status: SeatStatus.SEAT_STATUS_HELD },
        ],
      }),
    );
    const res = await http().get(`/events/${EVENT_ID}/availability`);
    expect(res.body).toEqual({ seats: [{ seatId: SEAT_3, status: 'HELD' }] });
  });

  it.each([
    ['POST holds', 'holdSeats', () => http().post(`/events/${EVENT_ID}/holds`).send({ seatIds: [SEAT_1], idempotencyKey: KEY })],
    ['GET holds/me', 'getMyHold', () => http().get(`/events/${EVENT_ID}/holds/me`)],
  ] as const)('%s answers an INTERNAL envelope when inventory returns no hold', async (_name, rpc, send) => {
    inventory[rpc].mockReturnValue(of({}));
    const res = await send().set('Authorization', await auth());
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Inventory returned no hold' } });
  });

  it('POST holds without a token is 401', async () => {
    const res = await http().post(`/events/${EVENT_ID}/holds`).send({ seatIds: [SEAT_1], idempotencyKey: KEY });
    expect(res.status).toBe(401);
    expect(inventory.holdSeats).not.toHaveBeenCalled();
  });

  it('POST holds → 201, forwards the token subject as x-user-id', async () => {
    inventory.holdSeats.mockReturnValue(of({ hold: protoHold }));
    const res = await http()
      .post(`/events/${EVENT_ID}/holds`)
      .set('Authorization', await auth())
      .send({ seatIds: [SEAT_1, SEAT_2], idempotencyKey: KEY });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      holdId: HOLD_ID,
      eventId: EVENT_ID,
      seatIds: [SEAT_1, SEAT_2],
      expiresAt: protoHold.expiresAt,
      ttlSeconds: 600,
    });
    const [req, metadata] = inventory.holdSeats.mock.calls[0] as [unknown, Metadata];
    expect(req).toEqual({ eventId: EVENT_ID, seatIds: [SEAT_1, SEAT_2], idempotencyKey: KEY });
    expect(metadata.get('x-user-id')).toEqual(['user-1']);
  });

  it('a conflict carries x-error-details into the envelope as 409', async () => {
    inventory.holdSeats.mockReturnValue(
      throwError(() =>
        grpcError(status.ALREADY_EXISTS, 'Seats are no longer available', {
          'x-error-details': JSON.stringify({ unavailableSeatIds: [SEAT_2] }),
        }),
      ),
    );
    const res = await http()
      .post(`/events/${EVENT_ID}/holds`)
      .set('Authorization', await auth())
      .send({ seatIds: [SEAT_2], idempotencyKey: KEY });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_EXISTS');
    expect(res.body.error.details).toEqual({ unavailableSeatIds: [SEAT_2] });
  });

  it.each([
    ['empty seatIds', { seatIds: [], idempotencyKey: KEY }],
    ['non-uuid seat', { seatIds: ['nope'], idempotencyKey: KEY }],
    ['non-uuid key', { seatIds: [SEAT_1], idempotencyKey: 'abc' }],
    ['more than 50 seats', { seatIds: Array.from({ length: 51 }, () => SEAT_1), idempotencyKey: KEY }],
  ])('POST holds rejects %s with 400', async (_name, body) => {
    const res = await http()
      .post(`/events/${EVENT_ID}/holds`)
      .set('Authorization', await auth())
      .send(body);
    expect(res.status).toBe(400);
    expect(inventory.holdSeats).not.toHaveBeenCalled();
  });

  it('GET holds/me returns the hold, or a plain 404 when there is none', async () => {
    inventory.getMyHold.mockReturnValueOnce(of({ hold: protoHold }));
    const ok = await http().get(`/events/${EVENT_ID}/holds/me`).set('Authorization', await auth());
    expect(ok.status).toBe(200);
    expect(ok.body.holdId).toBe(HOLD_ID);
    const [, metadata] = inventory.getMyHold.mock.calls[0] as [unknown, Metadata];
    expect(metadata.get('x-user-id')).toEqual(['user-1']);

    inventory.getMyHold.mockReturnValueOnce(throwError(() => grpcError(status.NOT_FOUND, 'Hold')));
    const none = await http().get(`/events/${EVENT_ID}/holds/me`).set('Authorization', await auth());
    expect(none.status).toBe(404);
    expect(none.body.error.code).toBe('NOT_FOUND');
  });

  it('DELETE /holds/:id → 204 and forwards the user', async () => {
    inventory.releaseHold.mockReturnValue(of({}));
    const res = await http().delete(`/holds/${HOLD_ID}`).set('Authorization', await auth());
    expect(res.status).toBe(204);
    const [req, metadata] = inventory.releaseHold.mock.calls[0] as [unknown, Metadata];
    expect(req).toEqual({ holdId: HOLD_ID });
    expect(metadata.get('x-user-id')).toEqual(['user-1']);
  });

  it('DELETE with a non-uuid id is 400; without a token 401', async () => {
    expect((await http().delete('/holds/x').set('Authorization', await auth())).status).toBe(400);
    expect((await http().delete(`/holds/${HOLD_ID}`)).status).toBe(401);
  });

  it('an UNAVAILABLE inventory service is 503', async () => {
    inventory.getAvailability.mockReturnValue(throwError(() => grpcError(status.UNAVAILABLE, 'down')));
    expect((await http().get(`/events/${EVENT_ID}/availability`)).status).toBe(503);
  });
});
