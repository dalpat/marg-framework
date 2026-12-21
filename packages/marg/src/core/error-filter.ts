import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  type INestApplication,
} from '@nestjs/common'
import type { AbstractHttpAdapter } from '@nestjs/core'
import { ExceptionsHandler } from '@nestjs/core/exceptions/exceptions-handler.js'
import { HttpError } from '../http/exceptions.js'
import type { Request } from '../http/middleware.js'
import type { LogManager } from '../log/logger.js'
import { debugDetails, type ErrorHandler, messageOf, statusText } from './errors.js'
import { wantsJson } from './wants-json.js'

/** Set on a request no route took (Nest's "not found" handler). */
const unknownRouteKey = Symbol('marg.unknownRoute')

/** Express's request and response, as the filter uses them. */
type HttpRequest = Request & IncomingMessage & { app?: object; [unknownRouteKey]?: true }
type HttpResponse = ServerResponse

/**
 * Marks requests that no route takes, so their 404 says "Not Found" (not Nest's "Cannot GET
 * /x"). Call it before Nest registers its "not found" handler (`app.listen()`). @internal
 */
export function markUnknownRoutes(app: INestApplication) {
  const adapter = app.getHttpAdapter()
  const setNotFoundHandler = adapter.setNotFoundHandler?.bind(adapter)
  if (setNotFoundHandler === undefined) return
  adapter.setNotFoundHandler = (handler, ...rest) =>
    setNotFoundHandler(
      (request: HttpRequest, response: HttpResponse, next: () => void) => {
        request[unknownRouteKey] = true
        return handler(request, response, next)
      },
      ...rest,
    )
}

/** What the filter and the reporting step need of one running app. */
interface AppErrors {
  readonly errors: ErrorHandler
  readonly adapter: AbstractHttpAdapter
  readonly logger: LogManager
}

/** The running apps, by Nest's HTTP adapter and by Express's app (`request.app`). */
const apps = new WeakMap<object, AppErrors>()

/**
 * Connects an app's error handling to its HTTP adapter (before Nest uses it), and makes Nest
 * report every error once, before any filter answers it. @internal
 */
export function useErrorHandling(
  adapter: AbstractHttpAdapter,
  errors: ErrorHandler,
  logger: LogManager,
) {
  const app: AppErrors = { errors, adapter, logger }
  apps.set(adapter, app)
  apps.set(adapter.getInstance() as object, app)
  reportBeforeFilters()
}

const reportingKey = Symbol.for('marg.reportBeforeFilters')

/**
 * Every HTTP error Nest handles goes through `ExceptionsHandler.next()`: from guards, Marg's
 * middleware, pipes, interceptors, controllers, Nest's middleware, unknown routes and the body
 * parser. Nest then picks the filter (the app's own first). Marg reports the error there, just
 * before Nest picks, so reporting does not depend on which filter answers (like Laravel, where
 * rendering never stops reporting). Nest's own behaviour is unchanged.
 */
function reportBeforeFilters() {
  const prototype = ExceptionsHandler.prototype as ExceptionsHandler & { [reportingKey]?: true }
  if (prototype[reportingKey] === true) return
  const next = prototype.next
  Object.defineProperty(prototype, reportingKey, { value: true })
  prototype.next = function (this: { applicationRef?: object }, exception, host) {
    try {
      const request = host.getArgByIndex<{ app?: object } | undefined>(0)
      const app =
        (this.applicationRef === undefined ? undefined : apps.get(this.applicationRef)) ??
        (request?.app === undefined ? undefined : apps.get(request.app))
      app?.errors.report(exception)
    } catch {
      // Reporting never stops the answer.
    }
    return next.call(this, exception, host)
  }
}

/**
 * Marg's answer to an error, as a Nest exception filter (`@Catch()`, everything): the error's own
 * `render()`, a render hook, or Laravel's one shape (JSON, or a simple HTML page for a browser
 * outside `/api`). Marg registers one for the app; the app's own filters come first.
 *
 * To add something to every error (an error tracker), extend it instead of Nest's `BaseExceptionFilter`,
 * and call `super.catch()` for Marg's answer:
 *
 * ```ts
 * @Catch()
 * export class TrackerFilter extends MargExceptionFilter {
 *   override catch(error: unknown, host: ArgumentsHost) {
 *     tracker.addBreadcrumb('error answered')
 *     return super.catch(error, host)
 *   }
 * }
 * ```
 *
 * Errors are reported before any filter runs, whichever answers: a filter does not report.
 */
@Catch()
export class MargExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): Promise<void> {
    // GraphQL, microservices and WebSockets have their own error handling: Nest's default for
    // them throws the error on.
    if (host.getType() !== 'http') throw error
    const request = host.switchToHttp().getRequest<HttpRequest>()
    const response = host.switchToHttp().getResponse<HttpResponse>()
    const app = apps.get(request.app as object)
    if (app === undefined) {
      // Not a Marg app's request: the plainest answer.
      if (!response.headersSent) sendJson(response, 500, { message: 'Server Error' })
      return Promise.resolve()
    }
    return answer(app, error, request, response).catch((failure: unknown) => {
      // The answer itself failed (a render hook threw): a plain 500, and the failure in the log.
      try {
        app.logger.write('error', messageOf(failure), { exception: failure }, 'ExceptionsHandler')
      } catch {
        // Logging never stops the answer.
      }
      if (!response.headersSent) sendJson(response, 500, { message: 'Server Error' })
      else response.end()
    })
  }
}

async function answer(
  app: AppErrors,
  error: unknown,
  request: HttpRequest,
  response: HttpResponse,
) {
  if (response.headersSent) {
    response.end()
    return
  }
  addErrorHeaders(error, response)
  const custom = await app.errors.customAnswer(error, request)
  if (custom !== undefined) {
    if (response.headersSent) return
    for (const [name, value] of Object.entries(custom.headers)) response.setHeader(name, value)
    app.adapter.reply(response, custom.body, custom.status)
    return
  }
  const { status, body } = app.errors.answer(error, request[unknownRouteKey] === true)
  if (wantsJson(request)) {
    sendJson(response, status, body)
  } else {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    const page = errorPage(status, body, app.errors.debug ? { error, request } : undefined)
    app.adapter.reply(response, page, status)
  }
}

function sendJson(response: HttpResponse, status: number, body: object) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(body))
}

/** Headers an HTTP exception carries, like `Retry-After` on a 429. */
function addErrorHeaders(error: unknown, response: HttpResponse) {
  try {
    if (!(error instanceof HttpException) && !(error instanceof HttpError)) return
    const headers = (error as { headers?: unknown }).headers
    if (typeof headers !== 'object' || headers === null) return
    for (const [name, value] of Object.entries(headers)) response.setHeader(name, String(value))
  } catch {
    // Headers are extra: the answer goes out without them.
  }
}

/**
 * The built-in error page: the status, its title and the message; with APP_DEBUG, the error,
 * the request's method and path, and the stack. Everything is escaped (messages can hold user
 * input).
 */
function errorPage(
  status: number,
  body: Readonly<Record<string, unknown>>,
  debug: { error: unknown; request: HttpRequest } | undefined,
) {
  // Laravel's page titles: "Server Error" for a 500, else the status text.
  const title = status === 500 ? 'Server Error' : statusText(status)
  const message = typeof body.message === 'string' ? body.message : title
  const errors =
    typeof body.errors === 'object' && body.errors !== null
      ? Object.values(body.errors as Record<string, unknown>).flatMap((list) =>
          Array.isArray(list) ? list.map(String) : [String(list)],
        )
      : []
  const parts = [`<h1>${status} <span>${escapeHtml(title)}</span></h1>`]
  if (message !== title) parts.push(`<p class="message">${escapeHtml(message)}</p>`)
  if (errors.length > 0) {
    parts.push(`<ul>${errors.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}</ul>`)
  }
  if (debug !== undefined) {
    const details = debugDetails(debug.error)
    const where =
      'file' in details && details.file !== undefined ? ` at ${details.file}:${details.line}` : ''
    parts.push(
      `<p class="request">${escapeHtml(`${debug.request.method} ${debug.request.originalUrl ?? debug.request.url}`)}</p>`,
      `<p class="exception">${escapeHtml(`${details.exception}${where}`)}</p>`,
      `<pre>${escapeHtml(details.trace.join('\n'))}</pre>`,
    )
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${status} ${escapeHtml(title)}</title>
<style>
body { margin: 0; font-family: system-ui, sans-serif; color: #1f2937; background: #f9fafb; }
main { max-width: 48rem; margin: 15vh auto; padding: 0 1.5rem; }
h1 { font-size: 1.5rem; font-weight: 600; }
h1 span { color: #6b7280; font-weight: 400; margin-left: .5rem; }
.request, .exception { color: #6b7280; font-family: ui-monospace, monospace; }
pre { overflow-x: auto; padding: 1rem; background: #f3f4f6; font-size: .8rem; line-height: 1.5; }
</style>
</head>
<body>
<main>
${parts.join('\n')}
</main>
</body>
</html>
`
}

function escapeHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
