/**
 * Who makes each request: a Bearer token, the session cookie, the remember-me cookie, or the
 * app's own `user` hook. A global Nest guard works it out once per request (and checks CSRF), then
 * keeps the user where Nest and Passport keep it: `request.user`.
 *
 * Like Laravel Sanctum, an `/api` request uses the session cookie only when it comes from the
 * app's own frontend (see `stateful.ts`). Other `/api` requests are stateless: their cookies are
 * ignored, none are sent, there is no CSRF check, and the login is a Bearer token.
 * @internal
 */
import type { IncomingHttpHeaders } from 'node:http'
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common'
import { currentTime } from '../core/clock.js'
import { currentFacadeRoot } from '../core/facade.js'
import { currentRequest } from '../core/request-context.js'
import { tableName } from '../orm/table-info.js'
import { randomString, sameSecret } from './app-key.js'
import { setAccess } from './authenticatable.js'
import { type CookieResponse, queueCookie, readCookies } from './cookies.js'
import type { CsrfExcept } from './csrf.js'
import type { AuthOptions } from './current-user.js'
import { Hash } from './hash.js'
import { findAccessToken, markTokenUsed } from './personal-access-token.js'
import { type SessionRecord, type Sessions, xsrfCookie } from './session.js'
import type { OwnSites } from './stateful.js'

/** The user model, as Marg's own code uses it. */
export interface UserModelClass {
  readonly name: string
  readonly table?: string | undefined
  find(id: never): Promise<object | null>
  firstWhere(column: never, value: never): Promise<object | null>
}

/** One app's auth parts. `startApp` makes it. */
export interface AuthRuntime {
  /** The sessions, when the app has `config/session.ts`. */
  readonly sessions: Sessions | undefined
  /** The user model: the class in `src/models` that extends `Authenticatable`. */
  readonly userModel: UserModelClass | undefined
  /** The app's own `auth.user` hook, tried when no token or session gives a user. */
  readonly findUser: AuthOptions['user']
  /** The app's own sites: their `/api` requests use the session cookie. */
  readonly ownSites: OwnSites
  /** `createApp({ csrf: { except } })`: paths that skip the CSRF check. */
  readonly csrfExcept?: CsrfExcept | undefined
  /**
   * Told when the CSRF check refuses a request that looks like a call from a server (no Origin,
   * Referer, Sec-Fetch-Site or cookies): the app logs a hint. `route` is the route's path.
   */
  readonly refusedServerCall?: ((method: string, route: string) => void) | undefined
  /** `marg/testing`'s `actingAs()`: the user a test request acts as, if any. @internal */
  actingAs?: ((request: AuthHttpRequest) => Promise<ActingAs | undefined>) | undefined
}

/** A test request's user, from `marg/testing`'s `actingAs()`. @internal */
export interface ActingAs {
  readonly user: object
  /** The token `tokenCan()` asks (`actingAs(user, { abilities })`), or `null`: like a session. */
  readonly token: object | null
  /** `Auth.logout()` ends it. */
  stop(): void
}

/** The token under which the running app's auth parts are bound. @internal */
export const authRuntimeToken = Symbol.for('marg.authRuntime')

/** The request, as Marg's auth needs it (it is Express's request). */
export interface AuthHttpRequest {
  readonly method: string
  readonly headers: IncomingHttpHeaders
  readonly ip?: string | undefined
  readonly originalUrl?: string | undefined
  readonly url?: string | undefined
  user?: unknown
}

const stateKey = Symbol.for('marg.requestAuth')

/** What Marg knows about one request's login. */
export class RequestAuth {
  /** The session id (signed in the cookie). */
  sessionId: string | undefined
  /** The stored session, for a logged-in session. */
  record: SessionRecord | undefined
  /**
   * The request may use the session cookie: a `routes/web.ts` route, or an `/api` request from
   * the app's own frontend. `false`: cookies are ignored and none are sent (Laravel Sanctum).
   */
  stateful = true
  /** The user was logged in by the remember-me cookie on this request. */
  viaRemember = false
  /** A test's `actingAs()` gave the user. */
  actingAs: ActingAs | undefined

  constructor(
    readonly runtime: AuthRuntime,
    readonly request: AuthHttpRequest,
    readonly response: CookieResponse,
  ) {}
}

/** The 401 for guests, with Laravel's JSON: `{ "message": "Unauthenticated." }`. */
export class AuthenticationException extends UnauthorizedException {
  override readonly name = 'AuthenticationException'

  constructor() {
    super({ message: 'Unauthenticated.' })
  }
}

/** The message of a failed CSRF check: Laravel's, and what to do about it. */
export const csrfMismatchMessage =
  "CSRF token mismatch. Send the XSRF-TOKEN cookie's value as the X-XSRF-TOKEN header (the starter's api() helper and axios do)."

/** A cookie request failed the CSRF check: 403, `{ "message": "CSRF token mismatch. …" }`. */
export class TokenMismatchException extends ForbiddenException {
  override readonly name = 'TokenMismatchException'

  constructor() {
    super({ message: csrfMismatchMessage })
  }
}

/** The running app's auth parts, if any. */
function currentRuntime(): AuthRuntime | undefined {
  return currentFacadeRoot()?.boundValue(authRuntimeToken) as AuthRuntime | undefined
}

/** The login state of the request being handled now. */
export function currentRequestAuth(method: string): RequestAuth {
  const request = currentRequest()?.request as { [stateKey]?: RequestAuth } | undefined
  const state = request?.[stateKey]
  if (state === undefined) {
    throw new Error(
      `${method} works only while a request is handled (in a controller, request class or service). ` +
        (currentRuntime() === undefined ? 'The app has not started.' : ''),
    )
  }
  return state
}

/** The login state of the request being handled now, if any. */
export function requestAuthIfAny(): RequestAuth | undefined {
  const request = currentRequest()?.request as { [stateKey]?: RequestAuth } | undefined
  return request?.[stateKey]
}

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS'])

function header(request: AuthHttpRequest, name: string): string | undefined {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}

function hasUser(request: AuthHttpRequest) {
  return request.user !== undefined && request.user !== null
}

function nowSeconds() {
  return Math.floor(currentTime() / 1000)
}

/** A user id from a cookie or a row: numbers stay numbers. */
function idValue(id: unknown): never {
  return (typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id) as never
}

/** True when the request passes the CSRF check: same origin, or the right `X-XSRF-TOKEN`. */
function passesCsrf(state: RequestAuth, sessions: Sessions): boolean {
  if (header(state.request, 'sec-fetch-site') === 'same-origin') return true
  const token = header(state.request, 'x-xsrf-token')
  return (
    token !== undefined &&
    state.sessionId !== undefined &&
    sameSecret(token, sessions.csrfToken(state.sessionId))
  )
}

/** No Origin, Referer, Sec-Fetch-Site or cookies: not a browser, so likely a server (a webhook). */
function looksLikeServer(request: AuthHttpRequest) {
  return ['origin', 'referer', 'sec-fetch-site', 'cookie'].every(
    (name) => header(request, name) === undefined,
  )
}

function requestPathOf(request: AuthHttpRequest) {
  return (request.originalUrl ?? request.url ?? '/').split('?')[0] as string
}

function tokenMismatch(state: RequestAuth): never {
  state.response.setHeader('X-CSRF-Error', 'token-mismatch')
  throw new TokenMismatchException()
}

/** Sends the session cookie and the `XSRF-TOKEN` cookie (JavaScript reads it). */
function sendSessionCookies(state: RequestAuth, sessions: Sessions) {
  const id = state.sessionId as string
  queueCookie(
    state.response,
    sessions.settings.cookie,
    sessions.cookieValue(id),
    sessions.cookieOptions(true),
  )
  queueCookie(state.response, xsrfCookie, sessions.csrfToken(id), sessions.cookieOptions(false))
}

/**
 * A page of the frontend (served outside Nest): the session cookie and the `XSRF-TOKEN` cookie,
 * like every web answer in Laravel. So the page's first `POST` can send the token, also in a
 * browser that sends no `Sec-Fetch-Site` (plain HTTP on a host that is not localhost, older
 * Safari). Nothing is stored: a guest's session is only a signed id.
 * @internal
 */
export function sendPageCookies(
  sessions: Sessions,
  request: { readonly headers: IncomingHttpHeaders },
  response: CookieResponse,
) {
  const cookie = readCookies(header(request as AuthHttpRequest, 'cookie')).get(
    sessions.settings.cookie,
  )
  const id = sessions.idFromCookie(cookie) ?? sessions.newId()
  queueCookie(
    response,
    sessions.settings.cookie,
    sessions.cookieValue(id),
    sessions.cookieOptions(true),
  )
  queueCookie(response, xsrfCookie, sessions.csrfToken(id), sessions.cookieOptions(false))
}

/** A new session id for a logged-in user (so an old id can't be reused: session fixation). */
async function startUserSession(state: RequestAuth, sessions: Sessions, user: object) {
  if (state.sessionId !== undefined) await sessions.store.destroy(state.sessionId)
  state.sessionId = sessions.newId()
  state.record = { userId: (user as { id: string | number }).id, lastActivity: nowSeconds() }
  await sessions.store.write(state.sessionId, state.record, {
    ipAddress: state.request.ip,
    userAgent: header(state.request, 'user-agent'),
  })
  sendSessionCookies(state, sessions)
}

function forgetRememberCookie(state: RequestAuth, sessions: Sessions) {
  queueCookie(state.response, sessions.rememberCookie, '', sessions.rememberCookieOptions(0))
}

/**
 * The global Nest guard: works out the user of each request and sets `request.user`, before
 * route guards, route middleware, pipes and controllers run. It blocks only a stateful write
 * that fails the CSRF check (403), so another site can't log a browser in either (login CSRF).
 */
export class AuthenticateRequests implements CanActivate {
  constructor(private readonly runtime: AuthRuntime) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true
    const http = context.switchToHttp()
    const request = http.getRequest<AuthHttpRequest & { [stateKey]?: RequestAuth }>()
    if (request[stateKey] !== undefined) return true
    const state = new RequestAuth(this.runtime, request, http.getResponse<CookieResponse>())
    request[stateKey] = state

    const acting = await this.runtime.actingAs?.(request)
    if (acting !== undefined) {
      setAccess(acting.user, acting.token)
      state.actingAs = acting
      request.user = acting.user
    }

    // Whether the request is stateful alone decides about cookies and CSRF: a Bearer header
    // changes nothing (like Laravel's web routes and Sanctum). A stateful request uses its session
    // first (and passes the CSRF check before anything else), then a Bearer token.
    state.stateful = this.runtime.ownSites.isStateful(request)
    if (this.runtime.sessions !== undefined && state.stateful) {
      await this.startSession(state, this.runtime.sessions)
    }
    const authorization = header(request, 'authorization')
    if (authorization !== undefined && /^Bearer\s/i.test(authorization) && !hasUser(request)) {
      await this.userFromToken(state, authorization.slice(7).trim())
    }

    if (!hasUser(request) && this.runtime.findUser !== undefined) {
      request.user = (await this.runtime.findUser(request as never)) ?? null
    }
    request.user ??= null
    return true
  }

  private async userFromToken(state: RequestAuth, plainText: string) {
    const model = this.runtime.userModel
    if (model === undefined) return
    const token = await findAccessToken(plainText, tableName(model as never))
    if (token === undefined || token === null) return
    const user = await model.find(idValue(token.tokenableId))
    if (user === null) return
    await markTokenUsed(token)
    setAccess(user, token)
    state.request.user = user
  }

  private async startSession(state: RequestAuth, sessions: Sessions) {
    const { request } = state
    const cookies = readCookies(header(request, 'cookie'))
    const sessionCookie = cookies.get(sessions.settings.cookie)
    const rememberCookie = cookies.get(sessions.rememberCookie)

    const now = nowSeconds()
    const id = sessions.idFromCookie(sessionCookie)
    let record = id === undefined ? undefined : await sessions.store.read(id)
    if (
      id !== undefined &&
      record !== undefined &&
      record.lastActivity <= now - sessions.lifetimeSeconds
    ) {
      await sessions.store.destroy(id)
      record = undefined
    }
    state.sessionId = id ?? sessions.newId()
    state.record = record
    sendSessionCookies(state, sessions)

    // Like Laravel's CSRF check: every stateful write (not GET, HEAD or OPTIONS) must show it
    // comes from the app's own pages, with or without a cookie, unless its path is in
    // `csrf.except`. It runs here, in the global guard, so before route middleware (a throttle
    // too), request classes and the controller. The answer still sets the cookies above, so the
    // frontend can send the token and try again.
    if (
      !safeMethods.has(request.method) &&
      !this.runtime.csrfExcept?.matches(request.originalUrl ?? request.url ?? '/') &&
      !passesCsrf(state, sessions)
    ) {
      if (looksLikeServer(request)) {
        const route = (request as { route?: { path?: unknown } }).route?.path
        this.runtime.refusedServerCall?.(
          request.method,
          typeof route === 'string' ? route : requestPathOf(request),
        )
      }
      tokenMismatch(state)
    }

    // Like Laravel's lottery: about 2 requests in 100 delete old sessions.
    if (Math.random() < 0.02) await sessions.store.prune(now - sessions.lifetimeSeconds)

    const model = this.runtime.userModel
    if (hasUser(request) || model === undefined) return
    if (record !== undefined && record.userId !== null) {
      const user = await model.find(idValue(record.userId))
      if (user !== null) {
        setAccess(user, null)
        request.user = user
        if (now - record.lastActivity >= 60) await sessions.store.touch(state.sessionId, now)
        return
      }
    }
    if (rememberCookie !== undefined)
      await this.userFromRememberCookie(state, sessions, rememberCookie)
  }

  private async userFromRememberCookie(state: RequestAuth, sessions: Sessions, cookie: string) {
    const model = this.runtime.userModel as UserModelClass
    const userId = sessions.rememberUserId(cookie)
    const user = userId === undefined ? null : await model.find(idValue(userId))
    const fields = user as { id: string | number; rememberToken?: string | null } | null
    if (
      fields === null ||
      !sessions.rememberMatches(cookie, fields.id, fields.rememberToken ?? null)
    ) {
      forgetRememberCookie(state, sessions)
      return
    }
    await startUserSession(state, sessions, fields)
    setAccess(fields, null)
    state.viaRemember = true
    state.request.user = fields
  }
}

/** Built-in middleware `'auth'`: guests get 401 `{ "message": "Unauthenticated." }`. */
export class RequireAuthentication {
  handle<TResponse>(request: AuthHttpRequest, next: () => Promise<TResponse>): Promise<TResponse> {
    if (!hasUser(request)) throw new AuthenticationException()
    return next()
  }
}

/** Built-in middleware `'guest'`: a logged-in user gets 403 `{ "message": "Already authenticated." }`. */
export class RequireGuest {
  handle<TResponse>(request: AuthHttpRequest, next: () => Promise<TResponse>): Promise<TResponse> {
    if (hasUser(request)) throw new HttpException({ message: 'Already authenticated.' }, 403)
    return next()
  }
}

// ----- What the `Auth` facade does -----

function sessionsFor(state: RequestAuth, method: string): Sessions {
  const sessions = state.runtime.sessions
  if (sessions === undefined) {
    throw new Error(
      `${method} needs sessions, and the app has none: add config/session.ts (a new app has ` +
        "one) and list it in config/index.ts: export { default as session } from './session.js'",
    )
  }
  return sessions
}

function userModelFor(state: RequestAuth, method: string): UserModelClass {
  const model = state.runtime.userModel
  if (model === undefined) {
    throw new Error(
      `${method} needs the user model: a class in src/models that extends Authenticatable, ` +
        "like `export class User extends Authenticatable<'users'> {}`.",
    )
  }
  return model
}

/** The user is logged in for this request only: no session, no cookies (Laravel's `Auth::once()`). */
function loginForThisRequest(state: RequestAuth, user: object) {
  setAccess(user, null)
  state.viaRemember = false
  state.request.user = user
}

/**
 * Logs the user in: a new session (and the remember-me cookie when asked). A stateless request
 * (an `/api` request not from the app's own frontend) gets no session: the user is logged in for
 * this request only, like `Auth.once()`.
 */
export async function login(user: object, remember: boolean) {
  const state = currentRequestAuth('Auth.login()')
  const sessions = sessionsFor(state, 'Auth.login()')
  // A stateless request (API tools, mobile apps, other sites) gets no cookie session.
  if (!state.stateful) {
    loginForThisRequest(state, user)
    return
  }
  await startUserSession(state, sessions, user)
  const fields = user as {
    id: string | number
    rememberToken?: string | null
    save(): Promise<unknown>
  }
  if (remember) {
    if (fields.rememberToken === undefined) {
      throw new Error(
        `Remember me needs a remember_token column on the ${user.constructor.name} table: ` +
          "table.string('remember_token', 100).nullable()",
      )
    }
    if (fields.rememberToken === null || fields.rememberToken === '') {
      fields.rememberToken = randomString(60)
      await fields.save()
    }
    queueCookie(
      state.response,
      sessions.rememberCookie,
      sessions.rememberValue(fields.id, fields.rememberToken),
      sessions.rememberCookieOptions(),
    )
  }
  setAccess(user, null)
  state.viaRemember = false
  state.request.user = user
}

let dummyHash: Promise<string> | undefined

/** The user with this email and password, or `null`. Hashes the password again when needed. */
async function userWithPassword(
  state: RequestAuth,
  method: string,
  email: string,
  password: string,
) {
  const model = userModelFor(state, method)
  const user = (await model.firstWhere('email' as never, email as never)) as {
    password?: string
    save(): Promise<unknown>
  } | null
  if (user === null) {
    // Check a password anyway, so the answer takes as long as for a real user.
    dummyHash ??= Hash.make(randomString(20))
    await Hash.check(password, await dummyHash)
    return null
  }
  if (!(await Hash.check(password, user.password))) return null
  if (Hash.needsRehash(user.password as string)) {
    user.password = await Hash.make(password)
    await user.save()
  }
  return user
}

/** Checks the email and password; logs the user in when they match. */
export async function attempt(email: string, password: string, remember: boolean) {
  const state = currentRequestAuth('Auth.attempt()')
  sessionsFor(state, 'Auth.attempt()')
  const user = await userWithPassword(state, 'Auth.attempt()', email, password)
  if (user === null) return false
  await login(user, remember)
  return true
}

/**
 * Checks the email and password; when they match, the user is logged in for this request only
 * (no session, no cookies), like Laravel's `Auth::once()`.
 */
export async function once(email: string, password: string) {
  const state = currentRequestAuth('Auth.once()')
  const user = await userWithPassword(state, 'Auth.once()', email, password)
  if (user === null) return false
  loginForThisRequest(state, user)
  return true
}

/** Logs out: ends the session (or deletes the Bearer token the request used). */
export async function logout() {
  const state = currentRequestAuth('Auth.logout()')
  state.actingAs?.stop()
  const user = state.request.user as
    | {
        rememberToken?: string | null
        currentAccessToken?(): { delete(): Promise<void> } | null
        save(): Promise<unknown>
      }
    | null
    | undefined
  const token = user?.currentAccessToken?.() ?? null
  if (token !== null) {
    await token.delete()
    state.request.user = null
    return
  }
  const sessions = state.runtime.sessions
  if (sessions !== undefined && state.stateful) {
    if (state.sessionId !== undefined) await sessions.store.destroy(state.sessionId)
    state.sessionId = sessions.newId()
    state.record = undefined
    sendSessionCookies(state, sessions)
    forgetRememberCookie(state, sessions)
  }
  // Like Laravel: a new remember token, so every remember-me cookie of this user stops working.
  if (
    state.stateful &&
    user &&
    typeof user.rememberToken === 'string' &&
    user.rememberToken !== ''
  ) {
    user.rememberToken = randomString(60)
    await user.save()
  }
  state.viaRemember = false
  state.request.user = null
}
