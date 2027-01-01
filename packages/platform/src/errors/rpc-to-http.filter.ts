import { status } from '@grpc/grpc-js';
import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { rpcStatusToHttp } from './grpc-status.js';

interface GrpcError {
  code: status;
  details: string;
}

// A gRPC client rejects with a plain ServiceError (not an RpcException); its `message` is prefixed with "<code> <NAME>: ".
const isGrpcError = (e: unknown): e is GrpcError =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as GrpcError).code === 'number' &&
  typeof (e as GrpcError).details === 'string';

/** Gateway: gRPC errors → HTTP `{ error: { code, message } }`; HttpExceptions pass through; the rest → 500. */
@Catch()
export class RpcToHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(RpcToHttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (isGrpcError(exception) && rpcStatusToHttp(exception.code) !== 500) {
      res
        .status(rpcStatusToHttp(exception.code))
        .json({ error: { code: status[exception.code], message: exception.details } });
      return;
    }
    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    const code = isGrpcError(exception) ? exception.code : status.INTERNAL;
    res.status(500).json({ error: { code: status[code], message: 'Internal error' } });
  }
}
