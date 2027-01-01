import { Metadata, status } from '@grpc/grpc-js';
import { Catch, Logger, type RpcExceptionFilter } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { DomainError } from '@ticketing/ddd';
import { throwError, type Observable } from 'rxjs';
import { domainErrorToRpcStatus, ERROR_DETAILS_KEY } from './grpc-status.js';

// A driver error's message and stack embed the query's bound params (emails, hashes), so log its cause and SQL only.
const describeUnexpected = (exception: unknown): string => {
  if (!(exception instanceof Error)) return String(exception);
  const { cause, query } = exception as { cause?: unknown; query?: unknown };
  if (!(cause instanceof Error)) return exception.stack ?? exception.message;
  const code = (cause as { code?: unknown }).code;
  return `${exception.name}: ${cause.message}${code ? ` (${String(code)})` : ''}${typeof query === 'string' ? ` query=${query}` : ''}`;
};

/** gRPC services: DomainError → its gRPC status; anything unexpected → INTERNAL, logged, message hidden. */
@Catch()
export class DomainToRpcExceptionFilter implements RpcExceptionFilter {
  private readonly logger = new Logger(DomainToRpcExceptionFilter.name);

  catch(exception: unknown): Observable<never> {
    return throwError(() => this.toRpcError(exception));
  }

  private toRpcError(exception: unknown): object | string {
    if (exception instanceof RpcException) return exception.getError();
    if (exception instanceof DomainError) {
      const error = { code: domainErrorToRpcStatus(exception.code), message: exception.message };
      if (!exception.details) return error;
      const metadata = new Metadata();
      metadata.set(ERROR_DETAILS_KEY, JSON.stringify(exception.details));
      return { ...error, metadata };
    }
    this.logger.error(describeUnexpected(exception));
    return { code: status.INTERNAL, message: 'Internal error' };
  }
}
