# Config, cache and log

## Config

Values come from `.env`. Real environment variables win over `.env`.

1. Add a file in `config/`. Read `.env` only through `env`:

   ```ts
   // config/services.ts
   import { defineConfig } from 'marg/core'

   export default defineConfig((env) => ({
     stripe: {
       key: env.require('STRIPE_KEY'), // the app does not start without it
       timeoutSeconds: env.integer('STRIPE_TIMEOUT', 10),
     },
   }))
   ```

2. Add one line to `config/index.ts`:

   ```ts
   export { default as services } from './services.js'
   ```

3. Read it anywhere, typed:

   ```ts
   import { Config } from 'marg/core'

   Config.services.stripe.key
   ```

- Readers: `env.string`, `integer`, `number`, `boolean`, `list` (comma separated), `require`.
- Bad values stop start-up with **one list of every problem**.
- No global `env()`: app code reads `Config`, never `process.env`.

## Cache

```ts
import { Cache } from 'marg/cache'

const posts = await Cache.remember('posts', '10 minutes', () => Post.all())
await Cache.put('key', value, '1 hour') // no lifetime: forever
const value = await Cache.get<Settings>('key') // or null
await Cache.lock('reports', '10 seconds').run(async () => {
  // one at a time
})
```

- Also: `add`, `forever`, `has`, `pull`, `forget`, `flush`, `increment`, `decrement`, `many`.
- Lifetimes: `'30 seconds'`, `'10 minutes'`, `'2 days'`, seconds, or a `Date`.
- `.env`: `CACHE_STORE` = `database` (default), `memory` or `redis` (`REDIS_URL`).
- Another store: `Cache.store('redis')`.
- `marg cache:clear`, `marg cache:prune`.

### Rate limiting

```ts
import { RateLimiter } from 'marg/cache'

if (await RateLimiter.tooManyAttempts(key, 5)) {
  // too many: throw new TooManyRequestsException(…) from marg/http
}
await RateLimiter.hit(key) // counts for 60 seconds
```

## Log

```ts
import { Log } from 'marg/log'

Log.info('Order placed', { orderId: 42 })
Log.error('Payment failed', { error }) // an Error keeps its stack
Log.withContext({ tenant: 'acme' }) // on every later line of this request
```

- Levels: `debug`, `info`, `notice`, `warning`, `error`, `critical`, `alert`, `emergency`.
- `.env` only:
  - `LOG_LEVEL` (default: `debug` when `APP_ENV=local`, else `info`)
  - `LOG_FORMAT`: `text` or `json`
  - `LOG_CHANNEL`: `stderr`, `stdout`, `daily` or a list (`stderr,daily`)
  - `LOG_DAILY_DAYS` (14; files in `storage/logs/`)
- Every line of a request has its id (`X-Request-Id`, also sent back).
- Server errors (5xx) are logged with their stack. Keys like `password` are `[hidden]`.
- Nest's `Logger` writes through the same output.

## Time

Use `now()` from `marg/core` instead of `new Date()`, so tests can move time.

Next: [Frontend](frontend.md)
