# Upgrading to 0.3

From 0.2.x. The most important changes first. Run `marg build` and your tests after each step.

## Set `APP_DEBUG=false` on every server

`APP_DEBUG` did nothing before 0.3. Now a 500 answer with `APP_DEBUG=true` shows the error's
message, the file, the line and the stack trace to anyone. The 0.2 starter's `.env.example` had
`APP_DEBUG=true`, so a server set up from it has debug on.

- Set `APP_DEBUG=false` in the `.env` (or the environment) of every server: production, staging,
  any other.
- Marg warns at start-up and in `marg build` when `APP_DEBUG=true` and `APP_ENV` is not `local` or
  `testing`.
- Keep `APP_DEBUG=true` for local work (`APP_ENV=local`), like Laravel.

## Error answers have one shape

Every error answer is now `{ "message": "…" }` (a 422 adds `errors`). Nest's `error` and
`statusCode` keys are gone, and an unknown route says `"Not Found"`.

- **Frontend and client code** that reads `error` or `statusCode` from an error body: read the
  HTTP status instead. The starter's `api()` helper gives it as `ApiError.status`:

  ```ts
  try {
    await api('/api/orders', { body: order })
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) showMessage(error.body?.message)
  }
  ```

- Nest's `ValidationPipe`: `message` was a list of messages; it is now one string, and the list
  is in `messages`.

See [Errors](errors.md).

## Errors that should answer a status: extend `HttpError`

A `status` field on a plain error never set the answer's status: 0.2 answered 500, and 0.3 does
too. The way to answer 409 (or any 4xx or 5xx) is to extend `HttpError` from `marg/http`:

```ts
import { HttpError } from 'marg/http'

export class OutOfStock extends HttpError {
  override status = 409
}

throw new OutOfStock('Only 2 left.') // 409 { "message": "Only 2 left." }
```

`abort(409, 'Only 2 left.')` and Nest's exceptions (`throw new ConflictException()`) work too.

## Policy messages in request classes: `this.inspect()`

`authorize()` in a request class that returns `this.can(…)` answers 403 "This action is
unauthorized.", whatever the policy said. To keep the policy's own message
(`deny('You do not own this post.')`) or its 404 (`denyAsNotFound()`), return `this.inspect(…)`:

```ts
authorize() {
  return this.inspect('update', this.route('post')) // was: this.can('update', …)
}
```

Requests made by `marg make:request` before 0.3 use `this.can`.

## Webhooks outside `/api`

Since 0.2.1, every stateful write (`routes/web.ts`, and Nest controllers outside `/api`) needs
the CSRF proof, also without a cookie. A webhook (a call from another server) there gets 403.
Move it to `routes/api.ts`, or list its path: `createApp({ csrf: { except: ['webhooks/*'] } })`.

## Route matching is by specificity

The most specific route wins, whatever the order: a fixed segment beats a parameter, and a
parameter beats a wildcard. Before, the first route registered won. Two equally specific routes
that match the same URL now stop start-up, naming both: remove one, or make one more specific.

## Copy these from a new app

Make a new app (`marg new tmp-app`) and copy:

- In `package.json`, the `check` script's `marg db:types --check && marg route:types --check`.
- In `biome.json`, `"style": { "useImportType": "off" }` under `linter.rules`. (Biome's autofix
  turned a Nest provider's constructor import into `import type`, which Nest can't inject.)
- In `devDependencies`, `@types/express` (for `import type { Response } from 'express'`).
- In `config/app.ts`, the `trustedHosts` key. `TRUSTED_HOSTS` works without it; the key makes it
  typed and visible.
- `AGENTS.md` (the reference for you and your AI agent).
- `routes/types.ts`: run `marg route:types` once (`marg build` checks it).
