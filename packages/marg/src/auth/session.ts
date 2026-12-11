/**
 * Sessions: a signed cookie that holds the session id, and a row per logged-in session in the
 * `sessions` table (or in memory, for tests). Like Laravel, the config is `config/session.ts`.
 * @internal
 */

import { DB } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'
import { randomString, sameSecret, sign } from './app-key.js'
import type { CookieOptions } from './cookies.js'

/** `config/session.ts`, checked, with Marg's defaults for what it leaves out. */
export interface SessionSettings {
  /** `database` (the `sessions` table) or `memory` (this process only; for tests). */
  readonly driver: 'database' | 'memory'
  /** Minutes a session lasts with no request. */
  readonly lifetime: number
  /** The cookie ends when the browser closes. */
  readonly expireOnClose: boolean
  /** The session cookie's name. */
  readonly cookie: string
  readonly domain: string | undefined
  /** Cookies only over HTTPS. */
  readonly secure: boolean
  readonly sameSite: 'lax' | 'strict' | 'none'
  /**
   * More sites whose `/api` requests use the session cookie, like Sanctum's stateful domains
   * (`STATEFUL_DOMAINS=app.example.com,localhost:5173`). `APP_URL` and localhost on `PORT` always do.
   */
  readonly statefulDomains: readonly string[]
}

const sameSiteValues = ['lax', 'strict', 'none'] as const

/** Reads `config/session.ts`. Problems are added to `problems`. */
export function readSessionSettings(raw: unknown, problems: string[]): SessionSettings {
  const values = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const driver = values.driver ?? 'database'
  if (driver !== 'database' && driver !== 'memory') {
    problems.push(
      `session.driver (SESSION_DRIVER) must be 'database' or 'memory', got ${JSON.stringify(driver)} (config/session.ts)`,
    )
  }
  const lifetime = values.lifetime ?? 120
  if (!Number.isInteger(lifetime) || (lifetime as number) < 1) {
    problems.push(
      `session.lifetime (SESSION_LIFETIME) must be a whole number of minutes, got ${JSON.stringify(lifetime)} (config/session.ts)`,
    )
  }
  const cookie = values.cookie ?? 'marg_session'
  if (typeof cookie !== 'string' || !/^[\w.-]+$/.test(cookie)) {
    problems.push(
      `session.cookie (SESSION_COOKIE) must be a cookie name (letters, digits, '_', '-', '.'), got ${JSON.stringify(cookie)} (config/session.ts)`,
    )
  }
  const sameSite = String(values.sameSite ?? 'lax').toLowerCase()
  if (!(sameSiteValues as readonly string[]).includes(sameSite)) {
    problems.push(
      `session.sameSite (SESSION_SAME_SITE) must be 'lax', 'strict' or 'none', got ${JSON.stringify(values.sameSite)} (config/session.ts)`,
    )
  }
  const domain = values.domain
  const stateful = values.statefulDomains ?? []
  const statefulDomains =
    typeof stateful === 'string'
      ? stateful.split(',').map((site) => site.trim())
      : Array.isArray(stateful)
        ? stateful
        : undefined
  if (statefulDomains === undefined || statefulDomains.some((site) => typeof site !== 'string')) {
    problems.push(
      `session.statefulDomains (STATEFUL_DOMAINS) must be a list of hosts, like ['app.example.com', 'localhost:5173'], got ${JSON.stringify(stateful)} (config/session.ts)`,
    )
  }
  return {
    driver: driver === 'memory' ? 'memory' : 'database',
    lifetime: Number(lifetime),
    expireOnClose: values.expireOnClose === true,
    cookie: String(cookie),
    domain: typeof domain === 'string' && domain !== '' ? domain : undefined,
    secure: values.secure === true,
    sameSite: sameSite as SessionSettings['sameSite'],
    statefulDomains: (statefulDomains ?? []).filter(
      (site): site is string => typeof site === 'string' && site !== '',
    ),
  }
}

/** What is kept for a logged-in session. */
export interface SessionRecord {
  /** The logged-in user's id. */
  readonly userId: string | number | null
  /** Unix time (seconds) of the last request. */
  readonly lastActivity: number
}

/** The client a session belongs to (kept in the `sessions` table, like Laravel). */
export interface SessionClient {
  readonly ipAddress: string | undefined
  readonly userAgent: string | undefined
}

/** Where sessions are kept. */
export interface SessionStore {
  read(id: string): Promise<SessionRecord | undefined>
  write(id: string, record: SessionRecord, client: SessionClient): Promise<void>
  touch(id: string, lastActivity: number): Promise<void>
  destroy(id: string): Promise<void>
  /** Deletes the sessions with no request since `before` (unix seconds). */
  prune(before: number): Promise<void>
}

/** Sessions in this process's memory: for tests (they are lost when the app stops). */
export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>()

  async read(id: string) {
    return this.sessions.get(id)
  }

  async write(id: string, record: SessionRecord) {
    this.sessions.set(id, record)
  }

  async touch(id: string, lastActivity: number) {
    const record = this.sessions.get(id)
    if (record !== undefined) this.sessions.set(id, { ...record, lastActivity })
  }

  async destroy(id: string) {
    this.sessions.delete(id)
  }

  async prune(before: number) {
    for (const [id, record] of this.sessions) {
      if (record.lastActivity < before) this.sessions.delete(id)
    }
  }
}

/** Sessions in the `sessions` table (the starter's first migration makes it). */
export class DatabaseSessionStore implements SessionStore {
  constructor(private readonly table = 'sessions') {}

  private db() {
    return DB.kysely() as unknown as AnyKysely
  }

  async read(id: string): Promise<SessionRecord | undefined> {
    const row = await this.db()
      .selectFrom(this.table)
      .select(['user_id', 'last_activity'])
      .where('id', '=', id)
      .executeTakeFirst()
    if (row === undefined) return undefined
    const userId = row.user_id as string | number | bigint | null
    return {
      userId: typeof userId === 'bigint' ? Number(userId) : userId,
      lastActivity: Number(row.last_activity),
    }
  }

  async write(id: string, record: SessionRecord, client: SessionClient) {
    await this.db().deleteFrom(this.table).where('id', '=', id).execute()
    await this.db()
      .insertInto(this.table)
      .values({
        id,
        user_id: record.userId,
        ip_address: client.ipAddress?.slice(0, 45) ?? null,
        user_agent: client.userAgent ?? null,
        payload: '{}',
        last_activity: record.lastActivity,
      })
      .execute()
  }

  async touch(id: string, lastActivity: number) {
    await this.db()
      .updateTable(this.table)
      .set({ last_activity: lastActivity })
      .where('id', '=', id)
      .execute()
  }

  async destroy(id: string) {
    await this.db().deleteFrom(this.table).where('id', '=', id).execute()
  }

  async prune(before: number) {
    await this.db().deleteFrom(this.table).where('last_activity', '<', before).execute()
  }
}

/** The name of the cookie that JavaScript reads and sends back as `X-XSRF-TOKEN`. */
export const xsrfCookie = 'XSRF-TOKEN'

/** One app's sessions: the settings, the store and the key that signs the cookies. */
export class Sessions {
  readonly store: SessionStore

  constructor(
    readonly settings: SessionSettings,
    private readonly key: Buffer,
    store?: SessionStore,
  ) {
    this.store =
      store ??
      (settings.driver === 'memory' ? new MemorySessionStore() : new DatabaseSessionStore())
  }

  /** The remember-me cookie's name: the session cookie's, with `_remember`. */
  get rememberCookie() {
    return `${this.settings.cookie}_remember`
  }

  /** Seconds a session lasts with no request. */
  get lifetimeSeconds() {
    return this.settings.lifetime * 60
  }

  /** A new random session id (40 characters, like Laravel's). */
  newId() {
    return randomString(40)
  }

  /** The session cookie's value: the id and its signature. */
  cookieValue(id: string) {
    return `${id}.${sign(this.key, this.settings.cookie, id)}`
  }

  /** The session id in a cookie, when its signature is right. */
  idFromCookie(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    const dot = value.lastIndexOf('.')
    if (dot <= 0) return undefined
    const id = value.slice(0, dot)
    return sameSecret(value.slice(dot + 1), sign(this.key, this.settings.cookie, id))
      ? id
      : undefined
  }

  /** The CSRF token of a session (the `XSRF-TOKEN` cookie): it comes from the session id. */
  csrfToken(id: string) {
    return sign(this.key, 'xsrf', id)
  }

  /** The remember-me cookie's value for a user and their `remember_token`. */
  rememberValue(userId: string | number, rememberToken: string) {
    return `${userId}|${sign(this.key, 'remember', `${userId}|${rememberToken}`)}`
  }

  /** The user id in a remember-me cookie (check it with `rememberMatches`). */
  rememberUserId(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    const bar = value.indexOf('|')
    return bar > 0 ? value.slice(0, bar) : undefined
  }

  /** True when the remember-me cookie belongs to this user and their current `remember_token`. */
  rememberMatches(value: string, userId: string | number, rememberToken: string | null) {
    if (rememberToken === null || rememberToken === '') return false
    return sameSecret(value, this.rememberValue(userId, rememberToken))
  }

  /** Options of the session (and XSRF) cookie. */
  cookieOptions(httpOnly: boolean): CookieOptions {
    const { secure, sameSite, domain, expireOnClose } = this.settings
    return {
      httpOnly,
      secure,
      sameSite,
      domain,
      maxAge: expireOnClose ? undefined : this.lifetimeSeconds,
    }
  }

  /** Options of the remember-me cookie: 400 days (the longest browsers keep a cookie). */
  rememberCookieOptions(maxAge = 400 * 24 * 60 * 60): CookieOptions {
    const { secure, sameSite, domain } = this.settings
    return { httpOnly: true, secure, sameSite, domain, maxAge }
  }
}
