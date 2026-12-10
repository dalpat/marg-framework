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
