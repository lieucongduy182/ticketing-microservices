import { status } from '@grpc/grpc-js';
import type { DomainErrorCode } from '@ticketing/ddd';
import { domainErrorToRpcStatus, rpcStatusToHttp } from './grpc-status.js';

describe('domainErrorToRpcStatus', () => {
  it.each<[DomainErrorCode, status]>([
    ['NOT_FOUND', status.NOT_FOUND],
    ['VALIDATION', status.INVALID_ARGUMENT],
    ['CONFLICT', status.ALREADY_EXISTS],
    ['UNAUTHORIZED', status.UNAUTHENTICATED],
    ['FORBIDDEN', status.PERMISSION_DENIED],
  ])('%s -> %s', (code, expected) => {
    expect(domainErrorToRpcStatus(code)).toBe(expected);
  });
});

describe('rpcStatusToHttp', () => {
  it.each<[status, number]>([
    [status.NOT_FOUND, 404],
    [status.INVALID_ARGUMENT, 400],
    [status.ALREADY_EXISTS, 409],
    [status.UNAUTHENTICATED, 401],
    [status.PERMISSION_DENIED, 403],
    [status.UNAVAILABLE, 503],
    [status.DEADLINE_EXCEEDED, 504],
    [status.INTERNAL, 500],
    [status.UNKNOWN, 500],
    [status.RESOURCE_EXHAUSTED, 500],
  ])('%s -> %s', (code, expected) => {
    expect(rpcStatusToHttp(code)).toBe(expected);
  });
});
