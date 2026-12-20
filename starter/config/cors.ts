import { defineConfig } from 'marg/core'

// CORS: which other sites' pages may call your API from the browser. Your own frontend is on the
// same site and needs none. Other sites send a Bearer token; their cookies are never used.
export default defineConfig((env) => ({
  /** The paths that get CORS headers and preflight answers. `[]` turns CORS off. */
  paths: ['api/*'],
  /** The sites that may call, like `https://app.example.com`. `*`: every site. */
  origins: env.list('CORS_ALLOWED_ORIGINS', ['*']),
  /** Regular expressions for more sites, like `'^https://.*\\.example\\.com$'`. */
  originPatterns: [],
  /** The methods and request headers allowed. `*`: what the browser asks for. */
  methods: ['*'],
  headers: ['*'],
  /**
   * Response headers the other site's JavaScript may read. For the rate limit headers:
   * `['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']`.
   */
  exposedHeaders: [],
  /** Seconds a browser may keep a preflight answer. Not set: the browser's default. */
  // maxAge: 3600,
  /**
   * Send cookies with cross-site requests. `true` needs `origins` to list the sites, not `*`.
   * For your own frontend on another host; see "Frontend on another host" in the guide.
   */
  credentials: false,
}))
