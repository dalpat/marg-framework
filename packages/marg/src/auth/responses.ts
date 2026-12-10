import { ForbiddenException, HttpException, NotFoundException } from '@nestjs/common'

/** The default message of a denial, like Laravel's. */
export const unauthorizedMessage = 'This action is unauthorized.'

/**
 * A policy's answer with more than yes or no: a message, or another status. Make one with
 * `allow()`, `deny('…')`, `denyAsNotFound()` or `denyWithStatus(401)`.
 */
export class AuthorizationResponse {
  /** @internal Use `allow()`, `deny()`, `denyAsNotFound()` or `denyWithStatus()`. */
  constructor(
    readonly allowed: boolean,
    /** The message for the answer (denials). */
    readonly message: string | undefined = undefined,
    /** The HTTP status of a denial: 403 unless it says otherwise. */
    readonly status: number = 403,
  ) {}

  /** True when the action is denied. */
  denied() {
    return !this.allowed
  }

  /** Throws the denial as a Nest exception (403, or its status); does nothing when allowed. */
  authorize(): void {
    if (this.allowed) return
    if (this.status === 403) throw new AuthorizationException(this.message ?? unauthorizedMessage)
    if (this.status === 404) throw new NotFoundException(this.message)
    throw new HttpException(this.message ?? unauthorizedMessage, this.status)
  }
}

/**
 * The user may not do this. It is Nest's `ForbiddenException`, so Nest answers 403
 * (`{ "message": "This action is unauthorized.", "error": "Forbidden", "statusCode": 403 }`).
 */
export class AuthorizationException extends ForbiddenException {
  override readonly name = 'AuthorizationException'
}

/** Allows the action (the same as returning `true` from a policy method). */
export function allow() {
  return new AuthorizationResponse(true)
}

/** Denies the action with a message: `return deny('You do not own this post.')` (403). */
export function deny(message?: string) {
  return new AuthorizationResponse(false, message)
}

/** Denies the action and answers 404, so the user does not learn that the row exists. */
export function denyAsNotFound(message?: string) {
  return new AuthorizationResponse(false, message, 404)
}

/** Denies the action with another HTTP status, for example 401. */
export function denyWithStatus(status: number, message?: string) {
  return new AuthorizationResponse(false, message, status)
}

/** What a check gives: `true`/`false`, or a response. `undefined` and `null` deny. @internal */
export function toResponse(result: unknown): AuthorizationResponse {
  if (result instanceof AuthorizationResponse) return result
  return result === true ? allow() : deny()
}
