/**
 * The hosts `route()` may take from a request (the `Host` header, or a trusted proxy's
 * `X-Forwarded-Host`), like Laravel's TrustHosts, but on by default. Any client can send any
 * `Host`, so an untrusted one would put another site into the app's links (password reset
 * mails, later). Untrusted and malformed hosts give `APP_URL` instead; the request itself is
 * still answered.
 *
 * Trusted:
 * - `APP_URL`'s host and its subdomains, on any port;
 * - a local `APP_URL` (`localhost`, `127.0.0.1`, `[::1]`): every local host, on any port, so
 *   `marg dev` and tests on a free port work;
 * - `STATEFUL_DOMAINS` and `TRUSTED_HOSTS` entries: with a port, that port only; `*.example.com`
 *   also takes its subdomains.
 */
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A host we can use: a name or an IPv6 address in brackets, and an optional port. */
const hostPattern =
  /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)(?::(\d{1,5}))?$/

interface Pattern {
  readonly hostname: string
  readonly port: string | undefined
  readonly subdomains: boolean
}

export class TrustedHosts {
  private readonly patterns: Pattern[] = []
  private readonly local: boolean

  constructor(
    appUrl: string | undefined,
    statefulDomains: readonly string[] = [],
    trustedHosts: readonly string[] = [],
  ) {
    let appHost: string | undefined
    try {
      appHost = appUrl === undefined ? undefined : new URL(appUrl).hostname.toLowerCase()
    } catch {
      appHost = undefined
    }
    this.local = appHost !== undefined && localHosts.has(appHost)
    if (appHost !== undefined) {
      this.patterns.push({ hostname: appHost, port: undefined, subdomains: true })
    }
    for (const entry of [...statefulDomains, ...trustedHosts]) {
      const subdomains = entry.startsWith('*.')
      const parsed = parseHost(subdomains ? entry.slice(2) : entry)
      if (parsed !== undefined) this.patterns.push({ ...parsed, subdomains })
    }
  }

  /** True when `route()` may use this host (`example.com`, `example.com:8443`). */
  trusts(host: string | undefined): boolean {
    const parsed = host === undefined ? undefined : parseHost(host)
    if (parsed === undefined) return false
    if (this.local && localHosts.has(parsed.hostname)) return true
    return this.patterns.some(
      (pattern) =>
        (pattern.port === undefined || pattern.port === parsed.port) &&
        (parsed.hostname === pattern.hostname ||
          (pattern.subdomains && parsed.hostname.endsWith(`.${pattern.hostname}`))),
    )
  }
}

/** `Example.com:8443` → `{ hostname: 'example.com', port: '8443' }`; malformed → `undefined`. */
function parseHost(host: string): { hostname: string; port: string | undefined } | undefined {
  const match = hostPattern.exec(host.trim().toLowerCase())
  if (match === null || host.trim() !== host) return undefined
  const port = match[5]
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return undefined
  return { hostname: match[1] as string, port }
}
