/**
 * Reading cookies from a request and adding them to a response (Express's), with no extra package.
 * @internal
 */
import { currentTime } from '../core/clock.js'

export interface CookieOptions {
  /** Seconds until the cookie expires; `undefined`: when the browser closes; `0`: delete it now. */
  readonly maxAge?: number | undefined
  readonly httpOnly: boolean
  readonly secure: boolean
  readonly sameSite: 'lax' | 'strict' | 'none'
  readonly domain?: string | undefined
  readonly path?: string
}

/** The response, as the cookie helpers need it (Express's response has these). */
export interface CookieResponse {
  setHeader(name: string, value: string | readonly string[]): unknown
  getHeader(name: string): string | number | readonly string[] | undefined
  readonly headersSent?: boolean
}

/** The cookies of a request: `Cookie: a=1; b=2` is `{ a: '1', b: '2' }`. */
export function readCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>()
  if (header === undefined) return cookies
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const name = part.slice(0, index).trim()
    if (name === '' || cookies.has(name)) continue
    let value = part.slice(index + 1).trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    try {
      cookies.set(name, decodeURIComponent(value))
    } catch {
      cookies.set(name, value)
    }
  }
  return cookies
}

/** One `Set-Cookie` header value. */
export function cookieHeader(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`]
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`)
    const expires = new Date(currentTime() + Math.max(0, options.maxAge) * 1000)
    parts.push(`Expires=${(options.maxAge <= 0 ? new Date(0) : expires).toUTCString()}`)
  }
  if (options.domain !== undefined && options.domain !== '') parts.push(`Domain=${options.domain}`)
  if (options.httpOnly) parts.push('HttpOnly')
  if (options.secure || options.sameSite === 'none') parts.push('Secure')
  parts.push(`SameSite=${options.sameSite.charAt(0).toUpperCase()}${options.sameSite.slice(1)}`)
  return parts.join('; ')
}

const queuedCookies = Symbol('marg.queuedCookies')

/**
 * Adds a cookie to the response. Setting the same cookie again replaces it (one `Set-Cookie` per
 * name); cookies the app set itself are kept.
 */
export function queueCookie(
  response: CookieResponse,
  name: string,
  value: string,
  options: CookieOptions,
) {
  if (response.headersSent === true) return
  const holder = response as CookieResponse & { [queuedCookies]?: Map<string, string> }
  const queued = holder[queuedCookies] ?? new Map<string, string>()
  holder[queuedCookies] = queued
  queued.set(name, cookieHeader(name, value, options))
  const current = response.getHeader('Set-Cookie')
  const others = (Array.isArray(current) ? current : current === undefined ? [] : [String(current)])
    .map(String)
    .filter((header) => !queued.has(header.slice(0, header.indexOf('='))))
  response.setHeader('Set-Cookie', [...others, ...queued.values()])
}
