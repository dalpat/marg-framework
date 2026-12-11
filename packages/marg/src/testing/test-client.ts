import type { ActingAs, AuthHttpRequest, AuthRuntime } from '../auth/request-auth.js'
import { AuthenticateRequests, authRuntimeToken } from '../auth/request-auth.js'
import type { FacadeRoot } from '../core/facade.js'
import type { LoggedLine } from '../log/logger.js'
import { tableName } from '../orm/table-info.js'
import { assertionError } from './assertion-error.js'
import { CookieJar } from './cookie-jar.js'
import { TestResponse } from './test-response.js'

/** A model, as the test helpers need it: it has an `id`. */
export interface ModelWithId {
  readonly id: unknown
}

/** Headers for one request: `{ 'X-Tenant': 'acme' }`. */
export type RequestHeaders = Readonly<Record<string, string>>

/** What every client of one test app shares. @internal */
export interface AppContext {
  /** Like `http://127.0.0.1:41234`. */
  readonly url: string
  readonly facades: FacadeRoot
  /** The app's clock, in milliseconds (cookies expire by it). */
  readonly now: () => number
  /** Error lines the app logged while it handled a request (by `X-Request-Id`). */
  serverErrors(requestId: string | null): readonly LoggedLine[]
  /** The clients, by id, for `actingAs()`. */
  readonly clients: Map<string, TestClient>
  /** Proves a request comes from this test's client (`actingAs()`). */
  readonly secret: string
}

/** The header that says which test client sends a request. */
export const clientHeader = 'x-marg-test-client'

/** What a browser sends for a page; JSON requests send `application/json`. */
const browserAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

let clientCount = 0

/** Methods a browser sends without an `Origin` header (to the same origin). */
const safeMethods = new Set(['GET', 'HEAD'])

/**
 * Sends requests to the test app, like a browser on the app's own pages: cookies are kept
 * between requests, and it is same-origin (`Sec-Fetch-Site: same-origin`, `Origin` on writes,
 * plus the `XSRF-TOKEN` cookie as `X-XSRF-TOKEN`), so `/api` uses the session cookie and the
 * CSRF check passes, like they do for your frontend.
 *
 * `asApiClient()` (or `withToken()`) makes it an API tool instead, like Insomnia or a mobile app:
 * none of those browser headers, so `/api` is stateless (cookies ignored, Bearer tokens only).
 */
export class TestClient {
  /** @internal */
  readonly id = String(++clientCount)
  private readonly headers = new Map<string, string>()
  private readonly cookies: CookieJar
  /** Sends like an API tool (no browser headers): see `asApiClient()`. */
  private apiClient = false
  /** @internal The user of `actingAs()`. */
  acting: { readonly user: ModelWithId; readonly abilities?: readonly string[] } | undefined

  /** @internal */
  constructor(protected readonly context: AppContext) {
    this.cookies = new CookieJar(context.now)
    context.clients.set(this.id, this)
  }

  /** Sends this header with every later request: `withHeader('X-Tenant', 'acme')`. */
  withHeader(name: string, value: string): this {
    this.headers.set(name.toLowerCase(), value)
    return this
  }

  /** Sends these headers with every later request. */
  withHeaders(headers: RequestHeaders): this {
    for (const [name, value] of Object.entries(headers)) this.withHeader(name, value)
    return this
  }

  /**
   * Sends `Authorization: Bearer <token>` with every later request (an API token). The client is
   * an API client from now on (see `asApiClient()`).
   */
  withToken(token: string, type = 'Bearer'): this {
    return this.asApiClient().withHeader('Authorization', `${type} ${token}`)
  }

  /**
   * Later requests come from an API tool (Insomnia, Postman, a mobile app), not the app's own
   * frontend: no `Origin`, `Sec-Fetch-Site` or `X-XSRF-TOKEN` headers. So `/api` is stateless,
   * like Laravel Sanctum: cookies are ignored (it still sends them) and none are set; the login is
   * a Bearer token from `POST /api/token`.
   *
   * ```ts
   * const body = { email, password, deviceName: 'phone' }
   * const { token } = (await app.asApiClient().postJson('/api/token', body)).json<{ token: string }>()
   * await app.withToken(token).getJson('/api/user')
   * ```
   */
  asApiClient(): this {
    this.apiClient = true
    return this
  }

  /** Sets a cookie, sent with every later request (like a browser that has it). */
  withCookie(name: string, value: string): this {
    this.cookies.set(name, value)
    return this
  }

  /**
   * Later requests are made as this user, with no login (like Laravel's `actingAs`). With
   * `abilities`, the user acts through an API token that has only those: `tokenCan()` checks them.
   *
   * ```ts
   * await app.actingAs(user).postJson('/api/posts', { title: 'Hi' })
   * await app.actingAs(user, { abilities: ['posts:read'] }).getJson('/api/posts')
   * ```
   */
  actingAs(user: ModelWithId, options: { abilities?: readonly string[] } = {}): this {
    this.acting =
      options.abilities === undefined ? { user } : { user, abilities: options.abilities }
    return this
  }

  /** `GET`, like a browser asks for a page. */
  get(path: string, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('GET', path, undefined, false, headers)
  }

  /** `GET`, asking for JSON. */
  getJson(path: string, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('GET', path, undefined, true, headers)
  }

  /** `POST` with form fields (like an HTML form). For an API, use `postJson`. */
  post(path: string, data?: object, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('POST', path, data, false, headers)
  }

  /** `POST` with a JSON body, asking for JSON. */
  postJson(path: string, data?: unknown, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('POST', path, data, true, headers)
  }

  /** `PUT` with form fields. */
  put(path: string, data?: object, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('PUT', path, data, false, headers)
  }

  /** `PUT` with a JSON body, asking for JSON. */
  putJson(path: string, data?: unknown, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('PUT', path, data, true, headers)
  }

  /** `PATCH` with form fields. */
  patch(path: string, data?: object, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('PATCH', path, data, false, headers)
  }

  /** `PATCH` with a JSON body, asking for JSON. */
  patchJson(path: string, data?: unknown, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('PATCH', path, data, true, headers)
  }

  /** `DELETE` (with form fields, when given). */
  delete(path: string, data?: object, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('DELETE', path, data, false, headers)
  }

  /** `DELETE`, asking for JSON (with a JSON body, when given). */
  deleteJson(path: string, data?: unknown, headers?: RequestHeaders): Promise<TestResponse> {
    return this.send('DELETE', path, data, true, headers)
  }

  /**
   * Checks that the next request would be made by a logged-in user (this one, when given): by
   * `actingAs()`, the session cookie, the remember-me cookie or the API token.
   */
  async assertAuthenticated(user?: ModelWithId): Promise<void> {
    const current = (await this.currentUser()) as ModelWithId | null
    if (current === null) {
      throw assertionError('Expected a logged-in user, but the client is a guest.')
    }
    if (user !== undefined && !sameModel(current, user)) {
      throw assertionError(
        `Expected ${describeUser(user)} to be logged in, but ${describeUser(current)} is.`,
      )
    }
  }

  /** Checks that the next request would be made by a guest (nobody is logged in). */
  async assertGuest(): Promise<void> {
    const current = (await this.currentUser()) as ModelWithId | null
    if (current !== null) {
      throw assertionError(`Expected a guest, but ${describeUser(current)} is logged in.`)
    }
  }

  /** The headers of the next request (without a body). */
  private requestHeaders(method: string, json: boolean, extra: RequestHeaders = {}) {
    const headers: Record<string, string> = {
      accept: json ? 'application/json' : browserAccept,
      [clientHeader]: `${this.context.secret}.${this.id}`,
    }
    if (!this.apiClient) {
      // What a browser sends from the app's own page (fetch, or a form).
      headers['sec-fetch-site'] = 'same-origin'
      if (!safeMethods.has(method)) headers.origin = this.context.url
      const xsrf = this.cookies.get('XSRF-TOKEN')
      if (xsrf !== undefined) headers['x-xsrf-token'] = xsrf
    }
    const cookie = this.cookies.header()
    if (cookie !== undefined) headers.cookie = cookie
    for (const [name, value] of this.headers) headers[name] = value
    for (const [name, value] of Object.entries(extra)) headers[name.toLowerCase()] = value
    return headers
  }

  private async send(
    method: string,
    path: string,
    data: unknown,
    json: boolean,
    extra: RequestHeaders | undefined,
  ): Promise<TestResponse> {
    const headers = this.requestHeaders(method, json, extra)
    let body: string | undefined
    if (data !== undefined) {
      if (json) {
        headers['content-type'] ??= 'application/json'
        body = JSON.stringify(data)
      } else {
        headers['content-type'] ??= 'application/x-www-form-urlencoded'
        body = formFields(data).toString()
      }
    }
    const response = await fetch(new URL(path, this.context.url), {
      method,
      headers,
      redirect: 'manual',
      ...(body === undefined ? {} : { body }),
    })
    this.cookies.store(response.headers.getSetCookie())
    const text = await response.text()
    const requestId = response.headers.get('x-request-id')
    return new TestResponse(`${method} ${path}`, response.status, response.headers, text, () =>
      this.context.serverErrors(requestId),
    )
  }

  /** The user the app would see on the next request: Marg's own login check, run on its headers. */
  private async currentUser(): Promise<object | null> {
    const runtime = this.context.facades.boundValue(authRuntimeToken) as AuthRuntime
    const headers = this.requestHeaders('GET', true)
    // An `/api` request: an API client's cookies don't count there.
    headers.host = new URL(this.context.url).host
    const request: AuthHttpRequest & { header(name: string): string | undefined } = {
      method: 'GET',
      headers,
      ip: '127.0.0.1',
      originalUrl: '/api',
      header: (name: string) => headers[name.toLowerCase()],
    }
    const extra = { path: '/api', query: {} }
    const response = { setHeader: () => undefined, getHeader: () => undefined }
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => Object.assign(request, extra),
        getResponse: () => response,
      }),
    }
    await new AuthenticateRequests(runtime).canActivate(context as never)
    return (request.user ?? null) as object | null
  }
}

/**
 * `actingAs()` for the app's login check: the user of the client that sent the request, read
 * again from the database for each request (like a real login). @internal
 */
export function actingAsHook(context: AppContext): NonNullable<AuthRuntime['actingAs']> {
  return async (request) => {
    const sent = request.headers[clientHeader]
    const [secret, id] = (typeof sent === 'string' ? sent : '').split('.')
    if (secret !== context.secret || id === undefined) return undefined
    const client = context.clients.get(id)
    const acting = client?.acting
    if (client === undefined || acting === undefined) return undefined
    const model = acting.user.constructor as { find?(id: unknown): Promise<object | null> }
    if (typeof model.find !== 'function') {
      throw new TypeError('actingAs() needs a model (a user loaded from the database).')
    }
    const user = await model.find(acting.user.id)
    if (user === null) return undefined
    const stop = () => {
      if (client.acting === acting) client.acting = undefined
    }
    const result: ActingAs = {
      user,
      token: acting.abilities === undefined ? null : transientToken(acting.abilities, stop),
      stop,
    }
    return result
  }
}

/** The token of `actingAs(user, { abilities })`, like Sanctum's `TransientToken`. */
function transientToken(abilities: readonly string[], stop: () => void) {
  const can = (ability: string) => abilities.includes('*') || abilities.includes(ability)
  return {
    name: 'test',
    abilities: [...abilities],
    can,
    cant: (ability: string) => !can(ability),
    delete: async () => stop(),
  }
}

function sameModel(a: ModelWithId, b: ModelWithId) {
  return (
    String(a.id) === String(b.id) &&
    tableName(a.constructor as never) === tableName(b.constructor as never)
  )
}

function describeUser(user: ModelWithId) {
  return `${user.constructor.name} ${String(user.id)}`
}

/** Form fields, the way a browser (and PHP, and Express) nest them: `tags[0]=a&address[city]=x`. */
function formFields(data: unknown): URLSearchParams {
  const fields = new URLSearchParams()
  const add = (name: string, value: unknown) => {
    if (value === undefined) return
    if (value === null) fields.append(name, '')
    else if (value instanceof Date) fields.append(name, value.toISOString())
    else if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) add(`${name}[${index}]`, item)
    } else if (typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) add(`${name}[${key}]`, item)
    } else fields.append(name, String(value))
  }
  if (typeof data === 'object' && data !== null) {
    for (const [key, value] of Object.entries(data)) add(key, value)
  }
  return fields
}
