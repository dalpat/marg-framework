/**
 * CORS: which other sites' pages may call the API. On by default for `api/*`, from
 * config/cors.ts (fixtures/cors-app), or Marg's defaults when an app has no such file
 * (fixtures/throttle-app). Nest's own CORS (the `cors` package) does the work.
 */
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { ConfigError, loadConfig } from '../src/core/config.js'
import { type RunningApp, startApp } from '../src/core/index.js'

const fixtures = join(import.meta.dirname, 'fixtures')
const corsApp = join(fixtures, 'cors-app')
const quietly = { port: 0, logs: false } as const

/** A preflight, as a browser sends it before a cross-site POST with JSON. */
function preflight(app: RunningApp, path: string, origin: string) {
  return fetch(`${app.url}${path}`, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-team',
    },
  })
}

function corsHeaders(response: Response) {
  return Object.fromEntries(
    [...response.headers].filter(([name]) => name.startsWith('access-control-') || name === 'vary'),
  )
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('config/cors.ts', () => {
  let app: RunningApp

  beforeAll(async () => {
    app = await startApp(join(corsApp, 'bootstrap/app.ts'), quietly)
  })

  afterAll(async () => {
    await app.close()
  })

  test('a preflight from an allowed site (CORS_ALLOWED_ORIGINS in .env): 204 and the headers', async () => {
    const response = await preflight(app, '/api/posts', 'https://app.example')

    expect(response.status).toBe(204)
    expect(corsHeaders(response)).toEqual({
      'access-control-allow-origin': 'https://app.example',
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type,x-team',
      'access-control-expose-headers': 'X-RateLimit-Remaining',
      'access-control-max-age': '600',
      vary: 'Access-Control-Request-Method, Origin, Access-Control-Request-Headers',
    })
  })

  test('a preflight from another site: 204, but no allowed origin (the browser stops)', async () => {
    const response = await preflight(app, '/api/posts', 'https://other.example')

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  test('wildcards in origins, and originPatterns', async () => {
    for (const origin of ['https://acme.tenant.example', 'https://pr-12.preview.example']) {
      const response = await preflight(app, '/api/posts', origin)
      expect(response.headers.get('access-control-allow-origin'), origin).toBe(origin)
    }
    for (const origin of ['https://tenant.example', 'https://evil.example/.preview.example']) {
      const response = await preflight(app, '/api/posts', origin)
      expect(response.headers.get('access-control-allow-origin'), origin).toBeNull()
    }
  })

  test('the real request, and error answers (404), have the headers too', async () => {
    const headers = { Origin: 'https://app.example' }
    const posts = await fetch(`${app.url}/api/posts`, { headers })
    expect(posts.status).toBe(200)
    expect(posts.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect(posts.headers.get('access-control-expose-headers')).toBe('X-RateLimit-Remaining')
    expect(posts.headers.get('access-control-allow-credentials')).toBeNull()

    const missing = await fetch(`${app.url}/api/nothing-here`, { headers })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('access-control-allow-origin')).toBe('https://app.example')
  })

  test('no CORS outside paths: routes/web.ts gets no headers, and no preflight answer', async () => {
    const page = await fetch(`${app.url}/page`, { headers: { Origin: 'https://app.example' } })
    expect(page.status).toBe(200)
    expect(corsHeaders(page)).toEqual({})

    const options = await preflight(app, '/page', 'https://app.example')
    expect(options.status).toBe(404)
    expect(corsHeaders(options)).toEqual({})
  })

  test('a Nest @Options() route under /api: only a real preflight is answered by CORS', async () => {
    const url = `${app.url}/api/nest/x`
    const plain = await fetch(url, { method: 'OPTIONS' })
    expect([plain.status, await plain.json()]).toEqual([200, { nest: true }])

    const withOrigin = await fetch(url, {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example' },
    })
    expect([withOrigin.status, await withOrigin.json()]).toEqual([200, { nest: true }])
    expect(withOrigin.headers.get('access-control-allow-origin')).toBe('https://app.example')

    const real = await preflight(app, '/api/nest/x', 'https://app.example')
    expect(real.status).toBe(204)
    expect(await real.text()).toBe('')
    expect(real.headers.get('access-control-allow-methods')).toBe('POST')
  })

  test('a tool like Insomnia (no Origin) is not affected', async () => {
    const response = await fetch(`${app.url}/api/posts`, { method: 'POST' })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ stored: true })
  })
})

describe('an app with no config/cors.ts (made before it): the defaults', () => {
  let app: RunningApp

  beforeAll(async () => {
    // The other app's .env set it in process.env.
    vi.stubEnv('CORS_ALLOWED_ORIGINS', '')
    app = await startApp(join(fixtures, 'throttle-app/bootstrap/app.ts'), quietly)
  })

  afterAll(async () => {
    await app.close()
  })

  test('every site may call api/*, without cookies', async () => {
    const response = await preflight(app, '/api/a', 'https://other.example')

    expect(response.status).toBe(204)
    expect(corsHeaders(response)).toEqual({
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'content-type,x-team',
      vary: 'Access-Control-Request-Method, Access-Control-Request-Headers',
    })
    const page = await fetch(`${app.url}/page`, { headers: { Origin: 'https://other.example' } })
    expect(corsHeaders(page)).toEqual({})
  })

  test('the Config values, and CORS_ALLOWED_ORIGINS from the environment', async () => {
    const code = { directory: join(fixtures, 'throttle-app'), extension: '.ts' }
    vi.stubEnv('CORS_ALLOWED_ORIGINS', '')
    expect((await loadConfig(code)).cors).toEqual({
      paths: ['api/*'],
      origins: ['*'],
      originPatterns: [],
      methods: ['*'],
      headers: ['*'],
      exposedHeaders: [],
      maxAge: undefined,
      credentials: false,
    })
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://a.example, https://b.example')
    expect((await loadConfig(code)).cors.origins).toEqual([
      'https://a.example',
      'https://b.example',
    ])
  })
})

describe('checked at start-up', () => {
  test("credentials with '*', and an origin with a path: one list of problems", async () => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', '*,https://app.example/')
    vi.stubEnv('CORS_CREDENTIALS', 'true')

    const starting = startApp(join(corsApp, 'bootstrap/app.ts'), quietly)

    await expect(starting).rejects.toThrow(ConfigError)
    await expect(starting).rejects.toThrow(
      [
        'The app cannot start: the config has 2 problems.',
        "  - cors.origins (CORS_ALLOWED_ORIGINS) has 'https://app.example/': an origin is a site with no path, like https://app.example (config/cors.ts)",
        "  - cors.credentials is true, so cors.origins can't be '*': browsers refuse that. List the sites, like CORS_ALLOWED_ORIGINS=https://app.example (config/cors.ts)",
      ].join('\n'),
    )
  })

  test('with credentials, no origin or pattern may let every site in', async () => {
    vi.stubEnv('CORS_ALLOWED_ORIGINS', 'https://*,https://*.tenant.example,localhost:3513')
    vi.stubEnv('CORS_ORIGIN_PATTERNS', '.*')
    vi.stubEnv('CORS_CREDENTIALS', 'true')
    const code = { directory: corsApp, extension: '.ts' }

    await expect(loadConfig(code)).rejects.toThrow(
      [
        'The app cannot start: the config has 3 problems.',
        "  - cors.origins (CORS_ALLOWED_ORIGINS) has 'localhost:3513': an origin needs http:// or https://, like http://localhost:3513 (config/cors.ts)",
        "  - cors.credentials is true, so cors.origins can't let every site in, but 'https://*' does. List the sites, like CORS_ALLOWED_ORIGINS=https://app.example (config/cors.ts)",
        "  - cors.credentials is true, so cors.originPatterns can't let every site in, but '.*' does. List the sites, like CORS_ALLOWED_ORIGINS=https://app.example (config/cors.ts)",
      ].join('\n'),
    )
  })

  test('values of the wrong kind', async () => {
    const code = { directory: join(fixtures, 'cors-mistakes-app'), extension: '.ts' }

    await expect(loadConfig(code)).rejects.toThrow(
      [
        'The app cannot start: the config has 4 problems.',
        '  - cors.paths must be a list of paths, like [\'api/*\'], got "api/*" (config/cors.ts)',
        "  - cors.originPatterns has '^https://(': not a valid regular expression (config/cors.ts)",
        '  - cors.maxAge must be a whole number of seconds, 0 or more, got -1 (config/cors.ts)',
        '  - cors.credentials must be true or false, got "yes" (config/cors.ts)',
      ].join('\n'),
    )
  })
})
