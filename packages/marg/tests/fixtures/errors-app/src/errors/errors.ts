import type { ErrorContext } from 'marg/core'
import { HttpError, type Request, response } from 'marg/http'

/** What the app's report hooks (and errors' own report()) saw, in order. */
export const reports: string[] = []

/** The context each QuotaExceeded hook and own report() got. */
export const contexts: ErrorContext[] = []

/** A plain error: bootstrap/app.ts reports it and renders it as 409. */
export class QuotaExceeded extends Error {
  constructor(readonly limit: number) {
    super(`The quota of ${limit} is used up.`)
  }
}

/** A subclass: the QuotaExceeded hooks match it too; it is in dontReport. */
export class DailyQuotaExceeded extends QuotaExceeded {
  constructor() {
    super(10)
    this.message = 'The daily quota is used up.'
  }
}

/** A render hook for it gives undefined: the default answer is used. */
export class Ignored extends Error {}

/** An HttpError: 409 with its message. Not reported (below 500). */
export class OutOfStock extends HttpError {
  override status = 409

  constructor() {
    super('Only 2 left in stock.')
  }
}

/** An HttpError 503 with Retry-After: its message shows, it is reported. */
export class ServiceUnavailable extends HttpError {
  override status = 503
  override headers = { 'Retry-After': 120 }
}

/** A subclass of a subclass: the status and the name come along. */
export class InvalidOrder extends HttpError {
  override status = 422
}
export class InvalidOrderLine extends InvalidOrder {}

/** A wrong status: a clear error when it is used. */
export class WrongStatus extends HttpError {
  override status = 700
}

/** Like an axios error: a `status` field (the other server's answer) is not an HTTP status here. */
export class AxiosLikeError extends Error {
  readonly isAxiosError = true
  readonly status = 404

  constructor() {
    super('Request failed with status code 404 (https://api.internal/keys/sk-secret)')
  }
}

/** Like the OpenAI SDK's AuthenticationError. */
export class OpenAiLikeError extends Error {
  readonly status = 401

  constructor() {
    super('401 Incorrect API key provided: sk-proj-secret')
  }
}

/** A plain error with a `status` field: ignored, a 500. Reported. */
export class UpstreamDown extends Error {
  readonly status = 503

  constructor() {
    super('The upstream at 10.0.0.7 is down.')
  }
}

/** Gives its own answer. */
export class RendersItself extends Error {
  render(request: Request) {
    return response({ message: 'Rendered by the error.', path: request.path }, 418)
  }
}

/** Its render() gives undefined: the default answer (500) is used. */
export class RendersNothing extends Error {
  render() {
    return undefined
  }
}

/** Reports itself: the hooks and the default log line do not run. */
export class ReportsItself extends Error {
  report(context: ErrorContext) {
    contexts.push(context)
    reports.push(`self: ${this.message}`)
  }
}

/** Reports itself and returns false: the hooks and the log line run too. */
export class ReportsAndGoesOn extends Error {
  report() {
    reports.push(`self first: ${this.message}`)
    return false
  }
}

/** Handled by the app's own global Nest filter (FiltersModule). */
export class AppFilterError extends Error {}
