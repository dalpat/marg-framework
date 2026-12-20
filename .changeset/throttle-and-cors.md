---
"marg": patch
---

- **Rate limits for routes:** `Throttle.perMinute(60)` from `marg/http`, attached like middleware
  (`.middleware(…)`, `Route.group()`, `createApp({ middleware: { api: [...] } })`). Also
  `perSecond`, `perHour`, `perDay`, `per(5, '10 minutes')`, `.and()`, `.by()`, `.bucket()` and
  `.global()`. Over the limit: 429 `{ "message": "Too Many Attempts." }` with `Retry-After` and
  `X-RateLimit-Reset`; every answer has `X-RateLimit-Limit` and `X-RateLimit-Remaining`. `marg route:list` shows them.
- **CORS, on by default for `api/*`:** a new `config/cors.ts` (`CORS_ALLOWED_ORIGINS` in `.env`).
  `credentials: true` with an origin that lets every site in stops the app at start-up.
- **Apps made before this change** now answer `api/*` with `Access-Control-Allow-Origin: *`: any
  site's page may call the API with a Bearer token, never with cookies. To narrow it, set
  `CORS_ALLOWED_ORIGINS=https://app.example.com` in `.env`, or copy `config/cors.ts` from a new
  app (`paths: []` turns it off).
- The `memory` cache store now drops expired items as it goes. A `RateLimiter` window keeps its
  own count, so many requests at once can no longer reset it.
