import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { type INestApplication, Logger } from '@nestjs/common';
import { EventStatus, type CatalogServiceClient } from '@ticketing/contracts/catalog/v1';
import { bootstrapHttpService, loadEnv } from '@ticketing/platform';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { of, throwError } from 'rxjs';
import request from 'supertest';
import { AppModule } from './app.module.js';
import { JWKS } from './auth/jwt-auth.guard.js';
import { CATALOG_CLIENT } from './catalog/catalog.controller.js';
import { gatewayEnvSchema } from './env.js';

const env = loadEnv(gatewayEnvSchema, {
  OTEL_SERVICE_NAME: 'api-gateway',
  HTTP_PORT: '0',
  LOG_LEVEL: 'silent',
});

const EVENT_ID = '0190a000-0000-7000-8000-000000000001';
const VENUE_ID = '0190a000-0000-7000-8000-000000000002';
const SECTION_ID = '0190a000-0000-7000-8000-000000000003';
const PUBLISHED_AT = '2027-02-01T10:00:00.000Z';
const ETAG = `"layout-${EVENT_ID}-${Date.parse(PUBLISHED_AT)}"`;

const protoEvent = {
  id: EVENT_ID,
  venueId: VENUE_ID,
  venueName: 'Hall',
  name: 'Concert',
  startsAt: '2027-03-01T12:00:00.000Z',
  status: EventStatus.EVENT_STATUS_PUBLISHED,
  publishedAt: PUBLISHED_AT,
  prices: [{ sectionId: SECTION_ID, priceVnd: '500000' }],
};

const protoLayout = {
  eventId: EVENT_ID,
  publishedAt: PUBLISHED_AT,
  venue: { id: VENUE_ID, name: 'Hall', width: 800, height: 600 },
  sections: [
    {
      id: SECTION_ID,
      code: '101',
      name: 'Floor',
      svgPath: 'M0 0',
      priceVnd: '500000',
      seats: [{ id: 's1', row: 'A', number: 1, x: 1.5, y: 2 }],
    },
    { id: 'sec2', code: '102', name: 'Balcony', svgPath: 'M1 1', seats: [] },
  ],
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
const tokenFor = (role: 'BUYER' | 'ADMIN') =>
  new SignJWT({ role })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('user-1')
    .setIssuer('ticketing-identity')
    .setAudience('ticketing')
    .setExpirationTime('5m')
    .sign(privateKey);

beforeAll(() => Logger.overrideLogger(false));

describe('catalog routes (stubbed catalog client)', () => {
  let app: INestApplication;
  const catalog = {
    listVenues: vi.fn(),
    createEvent: vi.fn(),
    publishEvent: vi.fn(),
    listPublishedEvents: vi.fn(),
    getEvent: vi.fn(),
    getEventLayout: vi.fn(),
  };

  beforeAll(async () => {
    app = await bootstrapHttpService({
      module: AppModule.forRoot(env, [
        { provide: CATALOG_CLIENT, useValue: catalog as unknown as CatalogServiceClient },
        { provide: JWKS, useValue: jwks },
      ]),
      corsOrigins: [],
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    vi.resetAllMocks();
    catalog.getEventLayout.mockReturnValue(of(protoLayout));
  });

  const http = () => request(app.getHttpServer());
  const asAdmin = async () => `Bearer ${await tokenFor('ADMIN')}`;
  const asBuyer = async () => `Bearer ${await tokenFor('BUYER')}`;

  it('GET /events lists published events as camelCase JSON with string prices', async () => {
    catalog.listPublishedEvents.mockReturnValue(of({ events: [protoEvent] }));
    const res = await http().get('/events');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      events: [
        {
          id: EVENT_ID,
          venueId: VENUE_ID,
          venueName: 'Hall',
          name: 'Concert',
          startsAt: protoEvent.startsAt,
          status: 'PUBLISHED',
          publishedAt: PUBLISHED_AT,
          prices: [{ sectionId: SECTION_ID, priceVnd: '500000' }],
        },
      ],
    });
  });

  it('GET /events/:id returns the event; a draft is 404 for the public', async () => {
    catalog.getEvent.mockReturnValueOnce(of(protoEvent));
    expect((await http().get(`/events/${EVENT_ID}`)).body.id).toBe(EVENT_ID);
    expect(catalog.getEvent).toHaveBeenCalledWith({ eventId: EVENT_ID, includeDraft: false });

    catalog.getEvent.mockReturnValueOnce(throwError(() => grpcError(status.NOT_FOUND, 'Event')));
    const res = await http().get(`/events/${EVENT_ID}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('layout: public caching headers, ETag, string prices, null for an unpriced section', async () => {
    const res = await http().get(`/events/${EVENT_ID}/layout`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300, s-maxage=86400');
    expect(res.headers.etag).toBe(ETAG);
    expect(catalog.getEventLayout).toHaveBeenCalledWith({ eventId: EVENT_ID, includeDraft: false });
    expect(res.body.sections[0].priceVnd).toBe('500000');
    expect(res.body.sections[0].svgPath).toBe('M0 0');
    expect(res.body.sections[1].priceVnd).toBeNull();
    expect(res.body.venue).toEqual({ id: VENUE_ID, name: 'Hall', width: 800, height: 600 });
  });

  it.each([[ETAG], [`W/${ETAG}`], [`"other", ${ETAG}`]])(
    'layout: If-None-Match %s → 304 with an empty body',
    async (header) => {
      const res = await http().get(`/events/${EVENT_ID}/layout`).set('If-None-Match', header);
      expect(res.status).toBe(304);
      expect(res.text).toBe('');
      expect(res.headers.etag).toBe(ETAG);
    },
  );

  it('layout: a stale If-None-Match gets a full 200', async () => {
    const res = await http().get(`/events/${EVENT_ID}/layout`).set('If-None-Match', '"old"');
    expect(res.status).toBe(200);
  });

  it('layout: a draft is 404 for the public', async () => {
    catalog.getEventLayout.mockReturnValue(throwError(() => grpcError(status.NOT_FOUND, 'Event')));
    const res = await http().get(`/events/${EVENT_ID}/layout`);
    expect(res.status).toBe(404);
  });

  it('layout: an ADMIN without the param gets the public path', async () => {
    const res = await http()
      .get(`/events/${EVENT_ID}/layout`)
      .set('Authorization', await asAdmin());
    expect(catalog.getEventLayout).toHaveBeenCalledWith({ eventId: EVENT_ID, includeDraft: false });
    expect(res.headers['cache-control']).toBe('public, max-age=300, s-maxage=86400');
    expect(res.headers.etag).toBe(ETAG);
  });

  it('layout: an ADMIN with ?includeDraft=true gets private no-store and no ETag', async () => {
    const res = await http()
      .get(`/events/${EVENT_ID}/layout?includeDraft=true`)
      .set('Authorization', await asAdmin())
      .set('If-None-Match', ETAG);
    expect(res.status).toBe(200);
    expect(catalog.getEventLayout).toHaveBeenCalledWith({ eventId: EVENT_ID, includeDraft: true });
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.etag).toBeUndefined();
  });

  it('layout: ?includeDraft=true is ignored for a BUYER and for anonymous', async () => {
    for (const auth of [`Bearer ${await tokenFor('BUYER')}`, undefined]) {
      catalog.getEventLayout.mockClear();
      const req = http().get(`/events/${EVENT_ID}/layout?includeDraft=true`);
      const res = await (auth ? req.set('Authorization', auth) : req);
      expect(res.status).toBe(200);
      expect(catalog.getEventLayout).toHaveBeenCalledWith({
        eventId: EVENT_ID,
        includeDraft: false,
      });
      expect(res.headers['cache-control']).toBe('public, max-age=300, s-maxage=86400');
    }
  });

  it('layout: anything but the literal "true" for includeDraft is not a draft request', async () => {
    const res = await http()
      .get(`/events/${EVENT_ID}/layout?includeDraft=1`)
      .set('Authorization', await asAdmin());
    expect(catalog.getEventLayout).toHaveBeenCalledWith({ eventId: EVENT_ID, includeDraft: false });
    expect(res.headers['cache-control']).toBe('public, max-age=300, s-maxage=86400');
  });

  it('layout: a public response without publishedAt is no-store with no ETag', async () => {
    catalog.getEventLayout.mockReturnValue(of({ ...protoLayout, publishedAt: '' }));
    const res = await http().get(`/events/${EVENT_ID}/layout`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers.etag).toBeUndefined();
  });

  it('layout: a non-UUID id is 400', async () => {
    const res = await http().get('/events/nope/layout');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ARGUMENT');
  });

  describe('admin routes', () => {
    const body = {
      venueId: VENUE_ID,
      name: 'Concert',
      startsAt: '2027-03-01T12:00:00+07:00',
      prices: [{ sectionId: SECTION_ID, priceVnd: '500000' }],
    };

    it('GET /admin/venues: anonymous 401, buyer 403, admin 200', async () => {
      catalog.listVenues.mockReturnValue(
        of({ venues: [{ id: VENUE_ID, slug: 'hall', name: 'Hall', sections: [] }] }),
      );
      expect((await http().get('/admin/venues')).status).toBe(401);
      expect(
        (await http().get('/admin/venues').set('Authorization', await asBuyer())).status,
      ).toBe(403);
      const res = await http().get('/admin/venues').set('Authorization', await asAdmin());
      expect(res.status).toBe(200);
      expect(res.body.venues[0].slug).toBe('hall');
    });

    it('POST /admin/events with a BUYER token → 403', async () => {
      const res = await http()
        .post('/admin/events')
        .set('Authorization', await asBuyer())
        .send(body);
      expect(res.status).toBe(403);
      expect(catalog.createEvent).not.toHaveBeenCalled();
    });

    it.each([
      '1.5',
      '',
      '-1',
      '+5',
      '1e3',
      '12 ',
      '007',
      '18446744073709551617',
      '9223372036854775808',
    ])('rejects priceVnd %j with 400', async (p) => {
      const res = await http()
        .post('/admin/events')
        .set('Authorization', await asAdmin())
        .send({ ...body, prices: [{ sectionId: SECTION_ID, priceVnd: p }] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGUMENT');
      expect(catalog.createEvent).not.toHaveBeenCalled();
    });

    it('rejects a numeric priceVnd, a bad startsAt and a non-UUID venueId', async () => {
      for (const bad of [
        { prices: [{ sectionId: SECTION_ID, priceVnd: 5 }] },
        { startsAt: '2027-03-01' },
        { startsAt: '2027-03-01T12:00:00' },
        { venueId: 'x' },
      ]) {
        const res = await http()
          .post('/admin/events')
          .set('Authorization', await asAdmin())
          .send({ ...body, ...bad });
        expect(res.status).toBe(400);
      }
      expect(catalog.createEvent).not.toHaveBeenCalled();
    });

    it('creates an event: forwards the body and answers 201 with the event', async () => {
      catalog.createEvent.mockReturnValue(
        of({ ...protoEvent, status: EventStatus.EVENT_STATUS_DRAFT, publishedAt: '' }),
      );
      const res = await http()
        .post('/admin/events')
        .set('Authorization', await asAdmin())
        .send(body);
      expect(res.status).toBe(201);
      expect(catalog.createEvent).toHaveBeenCalledWith(body);
      expect(res.body.status).toBe('DRAFT');
      expect(res.body.publishedAt).toBeNull();
    });

    it('publish: forwards the id and returns the event', async () => {
      catalog.publishEvent.mockReturnValue(of(protoEvent));
      const res = await http()
        .post(`/admin/events/${EVENT_ID}/publish`)
        .set('Authorization', await asAdmin());
      expect(res.status).toBe(200);
      expect(catalog.publishEvent).toHaveBeenCalledWith({ eventId: EVENT_ID });
      expect(res.body.status).toBe('PUBLISHED');
    });

    it('publish with unpriced sections → 400, message and missingSections passed through', async () => {
      catalog.publishEvent.mockReturnValue(
        throwError(() =>
          grpcError(status.INVALID_ARGUMENT, 'Sections without a price', {
            'x-error-details': JSON.stringify({ missingSections: ['102'] }),
          }),
        ),
      );
      const res = await http()
        .post(`/admin/events/${EVENT_ID}/publish`)
        .set('Authorization', await asAdmin());
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ARGUMENT');
      expect(res.body.error.message).toBe('Sections without a price');
      expect(res.body.error.details.missingSections).toEqual(['102']);
    });
  });
});
