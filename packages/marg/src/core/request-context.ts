import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

/** The HTTP request being handled now, as Marg's parts need it (like `?page=` for `paginate()`). */
export interface CurrentRequest {
  /** The request id: the client's `X-Request-Id` (when it is safe to use), else a new UUID. */
  readonly id: string
  /** The HTTP method, like `GET`. */
  readonly method: string
  /** Log context for the rest of this request (`Log.withContext()`). */
  readonly logContext: Record<string, unknown>
  /** The query string values: `?page=2` is `{ page: '2' }`. */
  readonly query: Readonly<Record<string, unknown>>
  /** The path, like `/api/posts`. */
  readonly path: string
  /** The path and query string as the client sent them, like `/api/posts?page=2&sort=title`. */
  readonly url: string
  /** The scheme and host, like `http://localhost:3000`. */
  readonly origin: string
  /** The scheme, `http` or `https` (`X-Forwarded-Proto` from a trusted proxy). */
  readonly scheme: string
  /** The host and port, like `localhost:3000` (`X-Forwarded-Host` from a trusted proxy). */
  readonly host: string
  /** The request itself (Express's), where the current user is kept as `request.user`. */
  readonly request: { user?: unknown }
}

const requests = new AsyncLocalStorage<CurrentRequest>()

/** The request the code runs for, or `undefined` outside a request (a command, a test). @internal */
export function currentRequest(): CurrentRequest | undefined {
  return requests.getStore()
}

/** Express's request, as `trackRequests` reads it. */
interface ExpressRequest {
  method?: string
  query?: unknown
  path?: string
  originalUrl?: string
  url?: string
  /** The scheme: `X-Forwarded-Proto` when the request came through a trusted proxy. */
  protocol?: string
  /** The host (and port): `X-Forwarded-Host` when the request came through a trusted proxy. */
  host?: string
  headers?: { host?: string | undefined; 'x-request-id'?: string | string[] | undefined }
  user?: unknown
}

/** Express's response, as `trackRequests` uses it. */
interface ExpressResponse {
  setHeader?(name: string, value: string): unknown
}

/** A request id from a client is used when it is short and plain (no spaces, quotes or newlines). */
const safeRequestId = /^[\w.:@/+=-]{1,200}$/

/**
 * Express middleware: the rest of the request runs with `currentRequest()` set, and the response
 * gets the request id (`X-Request-Id`). `startApp` adds it before Nest's routes. @internal
 */
export function trackRequests(
  request: ExpressRequest,
  response: ExpressResponse,
  next: () => void,
) {
  const sent = request.headers?.['x-request-id']
  const id = typeof sent === 'string' && safeRequestId.test(sent) ? sent : randomUUID()
  response.setHeader?.('X-Request-Id', id)
  const query =
    typeof request.query === 'object' && request.query !== null
      ? (request.query as Record<string, unknown>)
      : {}
  const host = request.host ?? request.headers?.host ?? 'localhost'
  requests.run(
    {
      id,
      method: request.method ?? 'GET',
      logContext: {},
      query,
      path: request.path ?? '/',
      url: request.originalUrl ?? request.url ?? request.path ?? '/',
      origin: `${request.protocol ?? 'http'}://${host}`,
      scheme: request.protocol ?? 'http',
      host,
      request,
    },
    next,
  )
}
