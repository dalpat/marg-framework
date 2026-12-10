import { AsyncLocalStorage } from 'node:async_hooks'

/** The HTTP request being handled now, as Marg's parts need it (like `?page=` for `paginate()`). */
export interface CurrentRequest {
  /** The query string values: `?page=2` is `{ page: '2' }`. */
  readonly query: Readonly<Record<string, unknown>>
  /** The path, like `/api/posts`. */
  readonly path: string
  /** The path and query string as the client sent them, like `/api/posts?page=2&sort=title`. */
  readonly url: string
  /** The scheme and host, like `http://localhost:3000`. */
  readonly origin: string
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
  query?: unknown
  path?: string
  originalUrl?: string
  url?: string
  protocol?: string
  headers?: { host?: string | undefined }
  user?: unknown
}

/**
 * Express middleware: the rest of the request runs with `currentRequest()` set. `startApp`
 * adds it before Nest's routes. @internal
 */
export function trackRequests(request: ExpressRequest, _response: unknown, next: () => void) {
  const query =
    typeof request.query === 'object' && request.query !== null
      ? (request.query as Record<string, unknown>)
      : {}
  const host = request.headers?.host ?? 'localhost'
  requests.run(
    {
      query,
      path: request.path ?? '/',
      url: request.originalUrl ?? request.url ?? request.path ?? '/',
      origin: `${request.protocol ?? 'http'}://${host}`,
      request,
    },
    next,
  )
}
