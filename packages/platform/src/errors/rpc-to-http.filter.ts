import { type Metadata, status } from '@grpc/grpc-js';
import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { ERROR_DETAILS_KEY, httpStatusToRpcName, rpcStatusToHttp } from './grpc-status.js';

interface GrpcError {
  code: status;
  details: string;
  metadata?: Metadata;
}

interface ErrorEnvelope {
  error: { code: string; message: string; details?: unknown };
}

// A gRPC client rejects with a plain ServiceError (not an RpcException); its `message` is prefixed with "<code> <NAME>: ".
const isGrpcError = (e: unknown): e is GrpcError =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as GrpcError).code === 'number' &&
  typeof (e as GrpcError).details === 'string';

const isEnvelope = (body: unknown): body is ErrorEnvelope =>
  typeof body === 'object' && body !== null && typeof (body as ErrorEnvelope).error === 'object';

// grpc-js details for these can carry internal addresses or stack traces: log them, never return them.
const GENERIC_MESSAGE: Partial<Record<number, string>> = {
  500: 'Internal error',
  503: 'Service unavailable',
  504: 'Upstream timeout',
};

const detailsOf = (e: unknown): unknown => {
  const raw = (e as GrpcError).metadata?.get(ERROR_DETAILS_KEY)[0];
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(String(raw));
  } catch {
    return undefined;
  }
};

/** Gateway: every error becomes HTTP `{ error: { code, message, details? } }`, gRPC errors with their mapped status. */
@Catch()
export class RpcToHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(RpcToHttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const httpStatus = exception.getStatus();
      const body = exception.getResponse();
      res
        .status(httpStatus)
        .json(
          isEnvelope(body)
            ? body
            : { error: { code: httpStatusToRpcName(httpStatus), message: exception.message } },
        );
      return;
    }
    const code = isGrpcError(exception) ? exception.code : status.INTERNAL;
    const httpStatus = rpcStatusToHttp(code);
    const generic = GENERIC_MESSAGE[httpStatus];
    if (generic)
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    // Without a generic message the status came from a real gRPC error, so `details` exists.
    const message = generic ?? (exception as GrpcError).details;
    const details = generic ? undefined : detailsOf(exception);
    res
      .status(httpStatus)
      .json({ error: { code: status[code], message, ...(details !== undefined && { details }) } });
  }
}
