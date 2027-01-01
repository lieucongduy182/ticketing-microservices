export type DomainErrorCode = 'NOT_FOUND' | 'VALIDATION' | 'CONFLICT' | 'UNAUTHORIZED' | 'FORBIDDEN';

export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    /** Sent to clients (gRPC metadata x-error-details, then the HTTP error envelope): keep it client-safe. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const notFound = (msg: string) => new DomainError('NOT_FOUND', msg);
export const validation = (msg: string, details?: Record<string, unknown>) =>
  new DomainError('VALIDATION', msg, details);
export const conflict = (msg: string) => new DomainError('CONFLICT', msg);
export const unauthorized = (msg: string) => new DomainError('UNAUTHORIZED', msg);
export const forbidden = (msg: string) => new DomainError('FORBIDDEN', msg);
