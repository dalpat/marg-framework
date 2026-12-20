/**
 * CORS: which other sites' pages may call the API, from config/cors.ts (Marg's defaults when the
 * app has none). Nest's own CORS does the work (`app.enableCors()`, the `cors` package), with
 * options picked per request: only paths in `cors.paths` get CORS headers or a preflight answer.
 * It runs before routing, so preflight `OPTIONS` requests, 404s and error answers are covered.
 * @internal
 */
import type { CorsOptionsDelegate, INestApplication } from '@nestjs/common'
import type { Env } from './env.js'

/** config/cors.ts, as Marg reads it. */
export interface CorsSettings {
  readonly paths: readonly string[]
  readonly origins: readonly string[]
  readonly originPatterns: readonly string[]
  readonly methods: readonly string[]
  readonly headers: readonly string[]
  readonly exposedHeaders: readonly string[]
  readonly maxAge: number | undefined
  readonly credentials: boolean
}

/** Marg's defaults, for each key config/cors.ts leaves out (or for an app without the file). */
export const corsDefaults: { [Key in keyof CorsSettings]-?: (env: Env) => unknown } = {
  paths: () => ['api/*'],
  origins: (env) => env.list('CORS_ALLOWED_ORIGINS', ['*']),
  originPatterns: () => [],
  methods: () => ['*'],
  headers: () => ['*'],
  exposedHeaders: () => [],
  maxAge: () => undefined,
  credentials: () => false,
}

const where = '(config/cors.ts)'

/** What is wrong with config/cors.ts: every problem, for the start-up error. */
export function corsProblems(cors: Record<string, unknown>): string[] {
  const problems: string[] = []
  for (const [key, example] of [
    ['paths', "['api/*']"],
    ['origins', "['https://app.example']"],
    ['originPatterns', "['^https://.*\\\\.example\\\\.com$']"],
    ['methods', "['GET', 'POST'] or ['*']"],
    ['headers', "['Content-Type'] or ['*']"],
    ['exposedHeaders', "['X-RateLimit-Remaining']"],
  ] as const) {
    const value = cors[key]
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      const what = key === 'paths' ? 'paths' : key === 'originPatterns' ? 'patterns' : 'names'
      problems.push(
        `cors.${key} must be a list of ${what}, like ${example}, got ${JSON.stringify(value)} ${where}`,
      )
    }
  }
  const origins = Array.isArray(cors.origins) ? (cors.origins as unknown[]) : []
  for (const origin of origins) {
    if (typeof origin !== 'string' || origin === '*') continue
    if (!/^https?:\/\//i.test(origin)) {
      const host = origin.replace(/^[a-z][a-z\d+.-]*:\/\//i, '')
      const scheme = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host) ? 'http' : 'https'
      problems.push(
        `cors.origins (CORS_ALLOWED_ORIGINS) has '${origin}': an origin needs http:// or ` +
          `https://, like ${scheme}://${host} ${where}`,
      )
    } else if (!origin.includes('*') && !isSite(origin)) {
      problems.push(
        `cors.origins (CORS_ALLOWED_ORIGINS) has '${origin}': an origin is a site with no path, ` +
          `like https://app.example ${where}`,
      )
    }
  }
  const patterns = Array.isArray(cors.originPatterns) ? (cors.originPatterns as unknown[]) : []
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue
    try {
      new RegExp(pattern)
    } catch {
      problems.push(`cors.originPatterns has '${pattern}': not a valid regular expression ${where}`)
    }
  }
  const maxAge = cors.maxAge
  if (maxAge !== undefined && (!Number.isInteger(maxAge) || (maxAge as number) < 0)) {
    problems.push(
      `cors.maxAge must be a whole number of seconds, 0 or more, got ${JSON.stringify(maxAge)} ${where}`,
    )
  }
  if (typeof cors.credentials !== 'boolean') {
    problems.push(
      `cors.credentials must be true or false, got ${JSON.stringify(cors.credentials)} ${where}`,
    )
  } else if (cors.credentials && origins.includes('*')) {
    problems.push(
      "cors.credentials is true, so cors.origins can't be '*': browsers refuse that. List the " +
        `sites, like CORS_ALLOWED_ORIGINS=https://app.example ${where}`,
    )
  }
  if (cors.credentials === true) {
    // With cookies, a wildcard that lets any site in is as bad as `*`: try a made-up site.
    const lets = (pattern: RegExp) => anySite.some((site) => pattern.test(site))
    const fix = `List the sites, like CORS_ALLOWED_ORIGINS=https://app.example ${where}`
    for (const origin of origins) {
      if (typeof origin === 'string' && origin !== '*' && origin.includes('*')) {
        if (lets(wildcard(origin))) {
          problems.push(
            `cors.credentials is true, so cors.origins can't let every site in, but '${origin}' does. ${fix}`,
          )
        }
      }
    }
    for (const pattern of patterns) {
      if (typeof pattern !== 'string') continue
      let compiled: RegExp
      try {
        compiled = new RegExp(pattern)
      } catch {
        continue // reported above
      }
      if (lets(compiled)) {
        problems.push(
          `cors.credentials is true, so cors.originPatterns can't let every site in, but '${pattern}' does. ${fix}`,
        )
      }
    }
  }
  return problems
}

/** Made-up sites: a pattern that lets them in lets every site in. */
const anySite = ['https://marg-cors-check.invalid', 'http://marg-cors-check.invalid']

/** True for `https://app.example` or `http://localhost:5173`: a scheme and a host, no path. */
function isSite(origin: string) {
  try {
    return new URL(origin).origin === origin
  } catch {
    return false
  }
}

/** Express's response, as the `Vary` step needs it. */
interface VaryResponse {
  setHeader(name: string, value: string): unknown
}

/** The request, as the CORS options need it (it is Express's request). */
interface CorsRequest {
  readonly method: string
  readonly originalUrl?: string
  readonly url?: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
}

/**
 * Turns on Nest's CORS with config/cors.ts. Call it before anything else is added to the app,
 * so it runs first (before Nest's own middleware and the routes).
 */
export function enableCors(app: INestApplication, cors: CorsSettings) {
  if (cors.paths.length === 0) return
  const paths = cors.paths.map(pathPattern)
  const anyOrigin = cors.origins.includes('*')
  const origins: (string | RegExp)[] = [
    ...cors.origins.map((origin) => (origin.includes('*') ? wildcard(origin) : origin)),
    ...cors.originPatterns.map((pattern) => new RegExp(pattern)),
  ]
  const anyMethod = cors.methods.includes('*')
  const anyHeader = cors.headers.includes('*')

  const isCorsPath = (request: CorsRequest) => {
    const path = requestPath(request)
    return paths.some((pattern) => pattern.test(path))
  }
  /** Like Laravel: a preflight is an OPTIONS request with Origin and Access-Control-Request-Method. */
  const isPreflight = (request: CorsRequest) =>
    request.method.toUpperCase() === 'OPTIONS' &&
    header(request, 'origin') !== undefined &&
    header(request, 'access-control-request-method') !== undefined

  // The answer to a preflight depends on the method it asks for (with `*`): caches must know.
  if (anyMethod) {
    app.use((request: CorsRequest, response: VaryResponse, next: () => void) => {
      if (isPreflight(request) && isCorsPath(request)) {
        response.setHeader('Vary', 'Access-Control-Request-Method')
      }
      next()
    })
  }

  const options: CorsOptionsDelegate<CorsRequest> = (request, done) => {
    if (!isCorsPath(request)) {
      done(null, { origin: false }) // not a CORS path: no headers, no preflight answer
      return
    }
    const isOptions = request.method.toUpperCase() === 'OPTIONS'
    if (isOptions && header(request, 'origin') === undefined) {
      done(null, { origin: false }) // an OPTIONS request of the app's own (a Nest @Options() route)
      return
    }
    const requested = header(request, 'access-control-request-method')
    done(null, {
      origin: anyOrigin ? '*' : origins,
      // `*`: the method the preflight asks for, like Laravel.
      methods: anyMethod ? (requested ?? 'GET,HEAD,PUT,PATCH,POST,DELETE') : [...cors.methods],
      // Not set: the cors package allows the headers the preflight asks for.
      ...(anyHeader ? {} : { allowedHeaders: [...cors.headers] }),
      exposedHeaders: [...cors.exposedHeaders],
      ...(cors.maxAge === undefined ? {} : { maxAge: cors.maxAge }),
      credentials: cors.credentials,
      optionsSuccessStatus: 204,
      // Not a preflight (no Access-Control-Request-Method): the route answers it.
      preflightContinue: isOptions && !isPreflight(request),
    })
  }
  app.enableCors(options)
}

/** `api/*` → a pattern for the path, like Laravel's `Str::is()`: `*` is anything. */
function pathPattern(path: string) {
  const trimmed = path === '/' ? '/' : path.replace(/^\/+|\/+$/g, '')
  const source = trimmed
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}$`, 'i')
}

/** `https://*.example.com` → a pattern: `*` is any part of a host. */
function wildcard(origin: string) {
  const source = origin
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, '\\$&'))
    .join('[^/]*')
  return new RegExp(`^${source}$`)
}

/** `/api/posts?page=2` → `api/posts` (and `/` stays `/`). */
function requestPath(request: CorsRequest) {
  const path = (request.originalUrl ?? request.url ?? '/').split('?')[0] as string
  return path === '/' ? '/' : path.replace(/^\/+|\/+$/g, '')
}

function header(request: CorsRequest, name: string) {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}
