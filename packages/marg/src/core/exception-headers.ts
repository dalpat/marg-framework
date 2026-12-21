import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import { HttpException } from '@nestjs/common'
import { catchError, throwError } from 'rxjs'
import { HttpError } from '../http/exceptions.js'

/**
 * A global Nest interceptor: an HTTP exception with a `headers` record (like
 * `TooManyRequestsException`'s `Retry-After`) gets those headers on its response. The exception
 * then goes on to Nest's exception filters as usual. @internal
 */
export class ExceptionHeadersInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      catchError((error: unknown) => {
        // `error` can be anything thrown (even `undefined`): only HttpExceptions are read.
        const headers =
          error instanceof HttpException || error instanceof HttpError
            ? (error as { headers?: unknown }).headers
            : undefined
        if (context.getType() === 'http' && typeof headers === 'object' && headers !== null) {
          const response = context.switchToHttp().getResponse<{
            setHeader(name: string, value: string): unknown
            headersSent?: boolean
          }>()
          if (response.headersSent !== true) {
            for (const [name, value] of Object.entries(headers)) {
              response.setHeader(name, String(value))
            }
          }
        }
        return throwError(() => error)
      }),
    )
  }
}
