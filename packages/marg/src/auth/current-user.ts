/**
 * The current user: the user of the request being handled, or `null` for a guest.
 *
 * Marg keeps it where Nest (and Passport) keep it: `request.user`. A Bearer token, the session
 * cookie or the remember-me cookie fill it (see `request-auth.ts`); the app's own `user` hook is
 * tried after them.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { currentRequest } from '../core/request-context.js'
import {
  AuthenticationException,
  attempt,
  login,
  logout,
  once,
  requestAuthIfAny,
} from './request-auth.js'
import type { CurrentUser } from './types.js'

/** The request, as the `user` hook sees it (it is Express's request). */
export interface AuthRequest {
  /** A header's value: `request.header('authorization')`. */
  header(name: string): string | undefined
  readonly headers: IncomingHttpHeaders
  readonly method: string
  readonly path: string
  readonly query: Readonly<Record<string, unknown>>
}

type MaybeUser = CurrentUser | null | undefined

/** `createApp({ auth: { … } })`. */
export interface AuthOptions {
  /**
   * The user model, when `src/models` has more than one class that extends `Authenticatable`.
   * With one (the starter's `User`), Marg finds it.
   */
  model?: abstract new (
    ...args: never[]
  ) => object

  /**
   * Advanced: another way to find the user (a custom guard), tried once per request when no
   * Bearer token or session cookie gave one. Give the user, or `null` for a guest:
   *
   * ```ts
   * auth: {
   *   user: async (request) => {
   *     const key = request.header('x-api-key')
   *     return key === undefined ? null : User.firstWhere('apiKey', key)
   *   },
   * }
   * ```
   *
   * A user that Nest code already put on `request.user` (like Passport's guards) is kept.
   */
  user?(request: AuthRequest): MaybeUser | Promise<MaybeUser>
}

/** `Auth.attempt(email, password, { remember })` and `Auth.login(user, { remember })`. */
export interface LoginOptions {
  /** Keep the user logged in after the session ends (a remember-me cookie for 400 days). */
  readonly remember?: boolean
}

/** The current request's user, or `null` (a guest, or no request). @internal */
export function currentUser(): CurrentUser | null {
  const user = currentRequest()?.request.user
  return (user ?? null) as CurrentUser | null
}

type UserId = CurrentUser extends { readonly id: infer Id } ? Id : unknown

/**
 * Login and the current user, like Laravel's `Auth` facade.
 *
 * ```ts
 * if (await Auth.attempt(email, password, { remember: true })) {
 *   return Auth.user()
 * }
 * await Auth.logout()
 * ```
 */
export const Auth = {
  /**
   * Checks the email and password. When they match, logs the user in (a new session, so an old
   * session id can't be reused) and gives `true`. Hashes the password again when its bcrypt cost
   * is not `BCRYPT_ROUNDS`.
   *
   * On a stateless request (an `/api` request that is not from the app's own frontend, like
   * Insomnia or a mobile app) there is no session: the user is logged in for this request only.
   * Give those clients a token (see `Auth.isApiClient()`), then they send `Authorization: Bearer <token>`.
   */
  attempt(email: string, password: string, options: LoginOptions = {}): Promise<boolean> {
    return attempt(email, password, options.remember === true)
  },

  /**
   * Logs this user in: a new session cookie (and a remember-me cookie with `remember: true`). On a
   * stateless request: for this request only, like `attempt()`.
   */
  login(user: CurrentUser, options: LoginOptions = {}): Promise<void> {
    return login(user, options.remember === true)
  },

  /**
   * Checks the email and password. When they match, the user is logged in for this request only
   * (no session, no cookie) and it gives `true`, like Laravel's `Auth::once()`.
   */
  once(email: string, password: string): Promise<boolean> {
    return once(email, password)
  },

  /**
   * Logs out: ends the session and forgets the remember-me cookie. For a request with a Bearer
   * token, deletes that token.
   */
  logout(): Promise<void> {
    return logout()
  },

  /** The user of the current request, or `null` for a guest. */
  user(): CurrentUser | null {
    return currentUser()
  },

  /**
   * The user of the current request; for a guest, throws (Nest answers 401). For routes behind
   * the `auth` middleware, where there is always a user: `Auth.userOrFail().tokens().get()`.
   */
  userOrFail(): CurrentUser {
    const user = currentUser()
    if (user === null) throw new AuthenticationException()
    return user
  },

  /** The current user's id, or `null` for a guest. */
  id(): UserId | null {
    const user = currentUser() as { id?: UserId } | null
    return user?.id ?? null
  },

  /** True when the request has a user. */
  check(): boolean {
    return currentUser() !== null
  },

  /** True when the request has no user. */
  guest(): boolean {
    return currentUser() === null
  },

  /** True when the remember-me cookie logged the user in on this request. */
  viaRemember(): boolean {
    return requestAuthIfAny()?.viaRemember ?? false
  },

  /**
   * True for an API tool or app (Insomnia, Postman, a mobile app, another server): an `/api`
   * request that is not from your own frontend. It gets no session cookie, so give it a token:
   * `user.createToken(...)`. Your own frontend gets `false` and uses the session cookie.
   */
  isApiClient(): boolean {
    return requestAuthIfAny()?.stateful === false
  },
} as const
