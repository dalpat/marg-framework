/**
 * Which requests use the session cookie, the Laravel Sanctum way:
 * - `routes/web.ts` (every path outside `/api`): always.
 * - `/api`: only from the app's own frontend. Everything else (Insomnia, Postman, curl, a mobile
 *   app, another site) is stateless: no session cookie is read or sent, no CSRF check, and the
 *   login is an `Authorization: Bearer` token.
 * @internal
 */
import type { IncomingHttpHeaders } from 'node:http'
import { apiPrefix } from '../core/frontend.js'

/** The request, as the check needs it (it is Express's request). */
export interface StatefulCheckRequest {
  readonly headers: IncomingHttpHeaders
  /** Express's host: the Host header, or X-Forwarded-Host from a trusted proxy. */
  readonly host?: string | undefined
  readonly originalUrl?: string | undefined
  readonly url?: string | undefined
}

/**
 * The app's own sites (`host` or `host:port`, like Sanctum's stateful domains): the `APP_URL`
 * host, `localhost`, `127.0.0.1` and `[::1]` on the app's port, and `session.statefulDomains`
 * (`STATEFUL_DOMAINS` in `.env`).
 */
export class OwnSites {
  private readonly hosts: ReadonlySet<string>

  constructor(appUrl: string | undefined, port: number, extra: readonly string[] = []) {
    const hosts = new Set<string>()
    const add = (site: string) => {
      const host = hostOf(site)
      if (host !== undefined) hosts.add(host)
    }
    if (appUrl !== undefined) add(appUrl)
    for (const host of ['localhost', '127.0.0.1', '[::1]']) add(`${host}:${port}`)
    for (const site of extra) add(site)
    this.hosts = hosts
  }

  /** The hosts, like `['localhost:3000', 'example.com']`. */
  list(): string[] {
    return [...this.hosts]
  }

  /** True when the `/api` request comes from the app's own frontend (see the file comment). */
  isStateful(request: StatefulCheckRequest): boolean {
    if (!isApiPath(requestPath(request))) return true
    const origin = header(request, 'origin')
    if (origin !== undefined) return this.isOwn(origin, request)
    const referer = header(request, 'referer')
    if (referer !== undefined) return this.isOwn(referer, request)
    // No Origin and no Referer (a GET with `Referrer-Policy: no-referrer`, or the address bar):
    // browsers still say where it comes from. Tools like curl and Insomnia send none of these.
    const site = header(request, 'sec-fetch-site')
    return site === 'same-origin' || site === 'none'
  }

  /**
   * Where a request says it comes from, by its `Origin` (else `Referer`): `'own'` (one of the
   * app's sites), `'other'` (another site, or `Origin: null`), or `undefined` when it says nothing
   * (curl and API tools; a browser always sends `Origin` with a POST).
   */
  comesFrom(request: StatefulCheckRequest): 'own' | 'other' | undefined {
    const page = header(request, 'origin') ?? header(request, 'referer')
    if (page === undefined) return undefined
    return this.isOwn(page, request) ? 'own' : 'other'
  }

  /** True when the page `url` (an Origin or Referer) is one of the app's sites, or this host. */
  private isOwn(url: string, request: StatefulCheckRequest): boolean {
    let page: URL
    try {
      page = new URL(url)
    } catch {
      return false // `Origin: null` (a sandboxed page) or nonsense
    }
    if (page.host === '') return false
    if (this.hosts.has(page.host)) return true
    // Same origin: the page and the request have the same host (the Host header, which a
    // browser sets itself; X-Forwarded-Host behind a trusted proxy). Works behind `marg dev`
    // too: it passes the Host header on.
    const host = request.host ?? header(request, 'host')
    if (host === undefined) return false
    try {
      return new URL(`${page.protocol}//${host}`).host === page.host
    } catch {
      return false
    }
  }
}

/** `/api` and every path under it (Express matches paths case-insensitively, so this does too). */
export function isApiPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower === apiPrefix || lower.startsWith(`${apiPrefix}/`)
}

function requestPath(request: StatefulCheckRequest) {
  return (request.originalUrl ?? request.url ?? '/').split('?')[0] as string
}

function header(request: StatefulCheckRequest, name: string): string | undefined {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}

/** `https://Example.com:8443/x`, `example.com:8443` or `example.com` → `example.com:8443` / `example.com`. */
function hostOf(site: string): string | undefined {
  const text = site.trim()
  if (text === '') return undefined
  try {
    return new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `http://${text}`).host || undefined
  } catch {
    return undefined
  }
}
