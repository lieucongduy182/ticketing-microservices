import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import {
  ArgumentsHost,
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DomainError } from '@ticketing/ddd';
import { firstValueFrom } from 'rxjs';
import { DomainToRpcExceptionFilter } from './domain-to-rpc.filter.js';
import { RpcToHttpExceptionFilter } from './rpc-to-http.filter.js';

beforeAll(() => Logger.overrideLogger(false));

const rpcErrorOf = (exception: unknown) =>
  firstValueFrom(new DomainToRpcExceptionFilter().catch(exception)).then(
    () => expect.unreachable(),
    (e: unknown) => e,
  );

describe('DomainToRpcExceptionFilter', () => {
  it('maps a DomainError to its gRPC status', async () => {
    await expect(rpcErrorOf(new DomainError('NOT_FOUND', 'event missing'))).resolves.toEqual({
      code: status.NOT_FOUND,
      message: 'event missing',
    });
  });

  it('carries DomainError details as x-error-details metadata, and none without details', async () => {
    const withDetails = (await rpcErrorOf(
      new DomainError('VALIDATION', 'Sections without price', { missingSections: ['101'] }),
    )) as { metadata: Metadata };
    expect(withDetails.metadata.get('x-error-details')).toEqual([JSON.stringify({ missingSections: ['101'] })]);
    await expect(rpcErrorOf(new DomainError('NOT_FOUND', 'x'))).resolves.not.toHaveProperty('metadata');
  });

  it('passes an RpcException through', async () => {
    const err = { code: status.UNAUTHENTICATED, message: 'bad token' };
    await expect(rpcErrorOf(new RpcException(err))).resolves.toEqual(err);
  });

  it('hides an unknown error behind INTERNAL', async () => {
    await expect(rpcErrorOf(new Error('db password leaked'))).resolves.toEqual({
      code: status.INTERNAL,
      message: 'Internal error',
    });
  });

  it('logs a failed query without its bound params', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const queryError = Object.assign(
      new Error('Failed query: select 1 from users where email = $1\nparams: victim@example.com'),
      { query: 'select 1 from users where email = $1', cause: Object.assign(new Error('connection lost'), { code: '08006' }) },
    );
    await rpcErrorOf(queryError);
    const output = JSON.stringify(logged.mock.calls);
    expect(output).not.toContain('victim@example.com');
    expect(output).toContain('connection lost');
    expect(output).toContain('select 1 from users where email = $1');
    logged.mockRestore();
  });
});

const httpReply = (exception: unknown) => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  new RpcToHttpExceptionFilter().catch(exception, host);
  return { status: res.status.mock.calls[0]?.[0], body: res.json.mock.calls[0]?.[0] };
};

const grpcError = (code: status, details: string) =>
  Object.assign(new Error(`${code} ${status[code]}: ${details}`), {
    code,
    details,
  }) as ServiceError;

describe('RpcToHttpExceptionFilter', () => {
  it.each([
    [status.UNAUTHENTICATED, 401],
    [status.NOT_FOUND, 404],
    [status.INVALID_ARGUMENT, 400],
  ])('maps gRPC %s to HTTP %s with the status name and details', (code, http) => {
    expect(httpReply(grpcError(code, 'nope'))).toEqual({
      status: http,
      body: { error: { code: status[code], message: 'nope' } },
    });
  });

  // grpc-js transport details can carry internal addresses.
  it.each([
    [status.INTERNAL, 500, 'Internal error'],
    [status.UNAVAILABLE, 503, 'Service unavailable'],
    [status.DEADLINE_EXCEEDED, 504, 'Upstream timeout'],
  ])('hides the gRPC details for %s (HTTP %s)', (code, http, message) => {
    expect(httpReply(grpcError(code, 'connect ECONNREFUSED 10.0.0.7:50051'))).toEqual({
      status: http,
      body: { error: { code: status[code], message } },
    });
  });

  it('adds x-error-details metadata to the envelope, ignoring malformed JSON', () => {
    const withMeta = (raw: string) => {
      const metadata = new Metadata();
      metadata.set('x-error-details', raw);
      return Object.assign(grpcError(status.INVALID_ARGUMENT, 'bad'), { metadata });
    };
    expect(httpReply(withMeta('{"missingSections":["101"]}')).body).toEqual({
      error: { code: 'INVALID_ARGUMENT', message: 'bad', details: { missingSections: ['101'] } },
    });
    expect(httpReply(withMeta('{nope')).body).toEqual({ error: { code: 'INVALID_ARGUMENT', message: 'bad' } });
  });

  it('passes an error envelope through unchanged', () => {
    const body = { error: { code: 'INVALID_ARGUMENT', message: 'bad', details: [] } };
    expect(httpReply(new BadRequestException(body))).toEqual({ status: 400, body });
  });

  it.each([
    [new UnauthorizedException(), 401, 'UNAUTHENTICATED', 'Unauthorized'],
    [new ForbiddenException(), 403, 'PERMISSION_DENIED', 'Forbidden'],
    [new NotFoundException('Cannot GET /nope'), 404, 'NOT_FOUND', 'Cannot GET /nope'],
    [
      new HttpException('Slow down', HttpStatus.TOO_MANY_REQUESTS),
      429,
      'RESOURCE_EXHAUSTED',
      'Slow down',
    ],
    [new HttpException('Gone', HttpStatus.GONE), 410, 'UNKNOWN', 'Gone'],
    [new HttpException('Bad gateway', HttpStatus.BAD_GATEWAY), 502, 'INTERNAL', 'Bad gateway'],
  ])(
    'wraps a plain HttpException (%#) into the error envelope',
    (exception, http, code, message) => {
      expect(httpReply(exception)).toEqual({ status: http, body: { error: { code, message } } });
    },
  );

  it('turns an unknown error into 500', () => {
    expect(httpReply(new TypeError('boom'))).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Internal error' } },
    });
  });
});
