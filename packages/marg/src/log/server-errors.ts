import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  type NestInterceptor,
} from '@nestjs/common'
import { catchError, throwError } from 'rxjs'
import type { LogManager } from './logger.js'

/**
 * A global Nest interceptor: an HTTP exception with a 5xx status (`throw new
 * ServiceUnavailableException()`) is logged at `error`, with its stack. Nest already logs other
 * errors (they become a 500) through Marg's logger. 4xx are the client's mistakes: not logged.
 * The exception then goes on to Nest's exception filters, so the response is Nest's. @internal
 */
export class LogServerErrorsInterceptor implements NestInterceptor {
  constructor(private readonly logger: LogManager) {}

  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpException && error.getStatus() >= 500) {
          this.logger.write('error', error.message, { exception: error }, 'ExceptionsHandler')
        }
        return throwError(() => error)
      }),
    )
  }
}
