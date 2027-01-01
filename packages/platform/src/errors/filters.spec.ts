import { status, type ServiceError } from '@grpc/grpc-js';
import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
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
    [status.UNAVAILABLE, 503],
    [status.NOT_FOUND, 404],
  ])('maps gRPC %s to HTTP %s with the status name', (code, http) => {
    expect(httpReply(grpcError(code, 'nope'))).toEqual({
      status: http,
      body: { error: { code: status[code], message: 'nope' } },
    });
  });

  it('hides the gRPC message on 500', () => {
    expect(httpReply(grpcError(status.INTERNAL, 'stack trace'))).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Internal error' } },
    });
  });

  it('passes an HttpException through', () => {
    const body = { error: { code: 'INVALID_ARGUMENT', message: 'bad', details: [] } };
    expect(httpReply(new BadRequestException(body))).toEqual({ status: 400, body });
  });

  it('turns an unknown error into 500', () => {
    expect(httpReply(new TypeError('boom'))).toEqual({
      status: 500,
      body: { error: { code: 'INTERNAL', message: 'Internal error' } },
    });
  });
});
