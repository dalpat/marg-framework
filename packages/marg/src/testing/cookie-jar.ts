/** One `Set-Cookie` header, read. */
export interface SetCookie {
  readonly name: string
  /** The value, decoded. */
  readonly value: string
  /** Seconds (`Max-Age`), if given. */
  readonly maxAge: number | undefined
  /** The `Expires` date, if given. */
  readonly expires: Date | undefined
}

/** Reads one `Set-Cookie` header value: `name=value; Max-Age=60; Path=/; HttpOnly`. */
export function readSetCookie(header: string): SetCookie {
  const [pair = '', ...attributes] = header.split(';')
  const index = pair.indexOf('=')
  const name = (index === -1 ? pair : pair.slice(0, index)).trim()
  const raw = index === -1 ? '' : pair.slice(index + 1).trim()
  let maxAge: number | undefined
  let expires: Date | undefined
  for (const attribute of attributes) {
    const [key = '', value = ''] = attribute.split('=').map((part) => part.trim())
    if (/^max-age$/i.test(key)) maxAge = Number(value)
    if (/^expires$/i.test(key)) expires = new Date(value)
  }
  return { name, value: decode(raw), maxAge, expires }
}

function decode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The cookies of a test client, like a browser keeps them: set by responses, sent with each
 * request, gone when they expire. Expiry follows the app's clock, so `app.travel()` ends them.
 */
export class CookieJar {
  private readonly cookies = new Map<string, { value: string; expiresAt: number }>()

  constructor(private readonly now: () => number) {}

  /** Keeps the cookies of a response. */
  store(setCookies: readonly string[]) {
    for (const header of setCookies) {
      const cookie = readSetCookie(header)
      const expiresAt =
        cookie.maxAge !== undefined && !Number.isNaN(cookie.maxAge)
          ? this.now() + cookie.maxAge * 1000
          : (cookie.expires?.getTime() ?? Number.POSITIVE_INFINITY)
      if (expiresAt <= this.now()) this.cookies.delete(cookie.name)
      else this.cookies.set(cookie.name, { value: cookie.value, expiresAt })
    }
  }

  /** Sets a cookie, like `withCookie('name', 'value')`. */
  set(name: string, value: string) {
    this.cookies.set(name, { value, expiresAt: Number.POSITIVE_INFINITY })
  }

  /** A cookie's value (decoded), if it is there and not expired. */
  get(name: string): string | undefined {
    const cookie = this.cookies.get(name)
    if (cookie === undefined) return undefined
    if (cookie.expiresAt <= this.now()) {
      this.cookies.delete(name)
      return undefined
    }
    return cookie.value
  }

  /** The `Cookie` header to send, or `undefined` when there are no cookies. */
  header(): string | undefined {
    const pairs: string[] = []
    for (const name of [...this.cookies.keys()]) {
      const value = this.get(name)
      if (value !== undefined) pairs.push(`${name}=${encodeURIComponent(value)}`)
    }
    return pairs.length === 0 ? undefined : pairs.join('; ')
  }
}
