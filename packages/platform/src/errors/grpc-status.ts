import { status } from '@grpc/grpc-js';
import type { DomainErrorCode } from '@ticketing/ddd';

const DOMAIN_TO_RPC: Record<DomainErrorCode, status> = {
  NOT_FOUND: status.NOT_FOUND,
  VALIDATION: status.INVALID_ARGUMENT,
  CONFLICT: status.ALREADY_EXISTS,
  UNAUTHORIZED: status.UNAUTHENTICATED,
  FORBIDDEN: status.PERMISSION_DENIED,
};

const RPC_TO_HTTP: Partial<Record<status, number>> = {
  [status.NOT_FOUND]: 404,
  [status.INVALID_ARGUMENT]: 400,
  [status.ALREADY_EXISTS]: 409,
  [status.UNAUTHENTICATED]: 401,
  [status.PERMISSION_DENIED]: 403,
  [status.UNAVAILABLE]: 503,
  [status.DEADLINE_EXCEEDED]: 504,
};

export const domainErrorToRpcStatus = (code: DomainErrorCode): status => DOMAIN_TO_RPC[code];

export const rpcStatusToHttp = (code: status): number => RPC_TO_HTTP[code] ?? 500;

const HTTP_TO_RPC: Partial<Record<number, status>> = {
  400: status.INVALID_ARGUMENT,
  401: status.UNAUTHENTICATED,
  403: status.PERMISSION_DENIED,
  404: status.NOT_FOUND,
  409: status.ALREADY_EXISTS,
  429: status.RESOURCE_EXHAUSTED,
  503: status.UNAVAILABLE,
};

/** Error-envelope code for a plain HTTP status, so the gateway speaks one error vocabulary. */
export const httpStatusToRpcName = (httpStatus: number): string => {
  const code = HTTP_TO_RPC[httpStatus];
  if (code !== undefined) return status[code];
  return httpStatus >= 500 ? 'INTERNAL' : 'UNKNOWN';
};

/** gRPC metadata key carrying a DomainError's `details` as JSON, read back by the gateway. */
export const ERROR_DETAILS_KEY = 'x-error-details';
