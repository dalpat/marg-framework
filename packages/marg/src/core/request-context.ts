import { AsyncLocalStorage } from 'node:async_hooks'

/** The HTTP request being handled now, as Marg's parts need it (like `?page=` for `paginate()`). */
export interface CurrentRequest {
  /** The query string values: `?page=2` is `{ page: '2' }`. */
  readonly query: Readonly<Record<string, unknown>>
  /** The path, like `/api/posts`. */
  readonly path: string
}

const requests = new AsyncLocalStorage<CurrentRequest>()

/** The request the code runs for, or `undefined` outside a request (a command, a test). @internal */
export function currentRequest(): CurrentRequest | undefined {
  return requests.getStore()
}

/**
 * Express middleware: the rest of the request runs with `currentRequest()` set. `startApp`
 * adds it before Nest's routes. @internal
 */
export function trackRequests(
  request: { query?: unknown; path?: string },
  _response: unknown,
  next: () => void,
) {
  const query =
    typeof request.query === 'object' && request.query !== null
      ? (request.query as Record<string, unknown>)
      : {}
  requests.run({ query, path: request.path ?? '/' }, next)
}
