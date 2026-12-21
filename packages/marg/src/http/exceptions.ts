import { HttpException } from '@nestjs/common'

/**
 * Too many attempts: Nest answers 429 with `{ "message": "…" }` and, when given, the
 * `Retry-After` header (seconds), like Laravel's `ThrottleRequestsException`.
 *
 * ```ts
 * throw new TooManyRequestsException('Too many login attempts. Please try again in 42 seconds.', 42)
 * ```
 */
export class TooManyRequestsException extends HttpException {
  override readonly name = 'TooManyRequestsException'
  /** Headers for the response (Marg adds them). */
  readonly headers: Readonly<Record<string, string>>

  constructor(message = 'Too Many Attempts.', retryAfterSeconds?: number) {
    super({ message }, 429)
    this.headers =
      retryAfterSeconds === undefined ? {} : { 'Retry-After': String(Math.ceil(retryAfterSeconds)) }
  }
}

/** What `new HttpError(message, options)` takes. */
export interface HttpErrorOptions {
  /** The HTTP status, 400–599. Default: the class's `status` (500 for HttpError itself). */
  readonly status?: number
  /** Headers for the answer, like `{ 'Retry-After': 60 }`. */
  readonly headers?: Readonly<Record<string, string | number>>
  /** The error that led to this one. */
  readonly cause?: unknown
}

/**
 * An error with an HTTP status, like Laravel's `HttpException`: the one way for an error class of
 * the app to choose its answer's status. Its message is shown for every status (5xx too), and its
 * headers reach the answer. Below 500 it is the client's mistake: not reported.
 *
 * ```ts
 * export class OutOfStock extends HttpError {
 *   override status = 409
 * }
 * throw new OutOfStock('Only 2 left.') // 409 { "message": "Only 2 left." }
 *
 * export class ServiceUnavailable extends HttpError {
 *   override status = 503
 *   override headers = { 'Retry-After': 60 }
 * }
 *
 * throw new HttpError('Gone for good.', { status: 410 })
 * ```
 *
 * A `status` field on any other error (an HTTP client's, an SDK's) means nothing to Marg: those
 * are bugs, answered 500 "Server Error" and reported.
 */
export class HttpError extends Error {
  /** The HTTP status, 400–599. */
  status: number
  /** Headers for the answer, like `{ 'Retry-After': 60 }`. */
  headers: Readonly<Record<string, string | number>>

  constructor(message?: string, options: HttpErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = new.target.name
    if (options.status !== undefined && httpErrorStatusProblem(options.status) !== undefined) {
      throw new Error(`${new.target.name}: ${httpErrorStatusProblem(options.status)}`)
    }
    this.status = options.status ?? 500
    this.headers = options.headers ?? {}
  }
}

/** What is wrong with an HttpError's status, if anything. @internal */
export function httpErrorStatusProblem(status: unknown): string | undefined {
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
    return undefined
  }
  return `an HttpError’s status must be a number from 400 to 599, got ${String(status)}.`
}
