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
