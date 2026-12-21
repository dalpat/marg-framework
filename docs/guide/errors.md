# Errors

Every error answer has one shape, Laravel's:

```jsonc
// 404 (route model binding; findOrFail(999) says "No Post found with id 999.")
{ "message": "No Post found." }
// 422
{ "message": "The title field is required.", "errors": { "title": ["The title field is required."] } }
// 500
{ "message": "Server Error" }
```

- Every source gives it: `abort()`, the `auth` and `guest` middleware, CSRF, `Throttle`, route
  model binding, request classes, policies, controllers, Nest's pipes (`ParseIntPipe`) and Nest's
  own exceptions (`throw new BadRequestException('Bad title')` → 400 `{ "message": "Bad title" }`).
- A route no one has: 404 `{ "message": "Not Found" }`. A bad JSON body: 400 "The request body
  is not valid JSON.". A body too large: 413 "The request body is too large.".
- A Nest exception with other keys keeps them: `new ConflictException({ message: 'Taken', code:
  'email_taken' })` answers `{ "message": "Taken", "code": "email_taken" }`. A list of messages
  (Nest's `ValidationPipe`) gives `message` (the first) and `messages` (all).
- HTTP errors keep their message, also from 500 up (`ServiceUnavailableException('Down')`). Any
  other error from 500 up says only "Server Error".
- Headers stay: `Retry-After` and `X-RateLimit-*` on a 429, CORS on every answer.

## HTTP errors of your own: `HttpError`

An error class sets its answer's status by extending `HttpError` (from `marg/http`), like
Laravel's `HttpException`:

```ts
// src/errors/OutOfStock.ts
import { HttpError } from 'marg/http'

export class OutOfStock extends HttpError {
  override status = 409
}

// src/errors/ServiceUnavailable.ts
export class ServiceUnavailable extends HttpError {
  override status = 503
  override headers = { 'Retry-After': 120 }
}

// anywhere
throw new OutOfStock('Only 2 left.') //         409 { "message": "Only 2 left." }
throw new ServiceUnavailable('Back soon.') //   503 { "message": "Back soon." }, Retry-After: 120
throw new HttpError('Gone for good.', { status: 410, headers: { … }, cause: error })
```

- The status is a number from 400 to 599. A wrong one (`700`) is an error that names the class:
  at once when passed to the constructor, else a 500 with a log line that says what to fix.
- Its message is shown for every status (5xx too), like Nest's `HttpException`. Its headers
  reach the answer. Its `name` is the class name (logs show `OutOfStock`, not `Error`).
- Below 500 it is the client's mistake: not reported. From 500 it is reported.
- **A `status` field on any other error means nothing.** Errors of an HTTP client or an SDK
  (axios, the OpenAI SDK, Octokit) often have one: they are bugs in your app, so they answer
  500 "Server Error", their message hidden, and are reported.
- `abort(409, 'Only 2 left.')` and Nest's own exceptions (`throw new ConflictException()`) work
  too. A Nest filter with `@Catch(HttpException)` does not catch an `HttpError` (it is not a Nest
  class): use `@Catch(HttpException, HttpError)`.

## Errors that answer and report themselves

Any error class (an `HttpError` or not) can have `render()` and `report()`, like Laravel:

```ts
// src/errors/InvalidOrder.ts
import type { ErrorContext } from 'marg/core'
import { type Request, response } from 'marg/http'

export class InvalidOrder extends Error {
  override name = 'InvalidOrder' // logs show the class, not `Error`

  render(request: Request) {
    return response({ message: this.message, path: request.path }, 422) // the whole answer
  }

  report(context: ErrorContext) {
    tracker.capture(this, context) // your error tracker
    return false // and report as usual too: the hooks and the log line
  }
}
```

- `render(request)`: returns `response(body, status)` from `marg/http`, or `undefined` for the
  usual answer.
- `report(context)`: replaces the hooks and the log line. Return `false` to report as usual too.
  `context` has the `requestId` (the `X-Request-Id` of the answer and of the log lines), `method`
  and `path`; it is empty outside a request.
- An error that `render()`s a 4xx answer is **still reported**, unless it is an HTTP error
  (`HttpError`, Nest's `HttpException`, `abort()`) or in `dontReport`, like Laravel.

## Report and render, for the whole app

```ts
// bootstrap/app.ts
import { createApp } from 'marg/core'
import { response } from 'marg/http'

export default createApp({
  errors: {
    report: [[Error, (error, context) => tracker.capture(error, context)]],
    render: [[InvalidOrder, (error, request) => response({ message: error.message }, 422)]],
    dontReport: [ClientDisconnected],
  },
})
```

- Each entry is `[ErrorClass, fn]`. It matches with `instanceof`, so subclasses match too
  (`[Error, …]` matches everything). `error` is typed as the class.
- `report`: every hook that matches runs, as well as the log line. It gets `(error, context)`:
  the same context as `report()` above.
- `render`: the first hook that matches and returns a response wins. `undefined` falls back.
- `dontReport`: no hooks and no log line for these classes.
- **What is reported:** errors that are not HTTP errors, and HTTP errors from 500 up. HTTP errors
  below 500 (an `HttpError`, `abort(404)`, 401, 403, 422, 429) are the client's mistakes: not
  reported.
- **Every error is reported once, before any filter answers it**, whichever filter answers
  (Marg's, or one of yours): rendering never stops reporting.
- An error your command throws (`marg posts:prune`) is reported too: the hooks and a log line
  (a cron run has no terminal), as well as the message the command prints.

## APP_DEBUG

- `APP_DEBUG=true` (a new app's `.env`): 500 answers show the real message and add
  `exception` (the class), `file`, `line` and `trace` (a list of lines). `file` and `line` are
  the first place in your code (not Marg's or a package's); in `trace`, package lines start with
  `vendor: `.
- `APP_DEBUG=false`: `{ "message": "Server Error" }`, nothing else.
- **Set `APP_DEBUG=false` on every server.** With `APP_DEBUG=true` and an `APP_ENV` other than
  `local` or `testing` (production, staging, …), start-up and `marg build` warn loudly: it shows
  your code's paths to anyone.

## JSON or an HTML page

- `/api` routes always answer JSON.
- `routes/web.ts` routes (and Nest controllers outside `/api`) answer JSON when the client asks
  for it: an `Accept` header with `json`, or `*/*` (or none) from a tool (curl, Insomnia). A
  browser gets a simple HTML page: the status, its title and the message. With `APP_DEBUG=true`
  it adds the request's method and path, and the trace. Everything on it is escaped.
- A page request no route takes still gets the frontend's page (client-side routing).

## Nest's filters

Your own Nest exception filter (`@Catch()`) wins over Marg's answer: on a method or a controller
(`@UseFilters()`), or for the whole app. There is no `main.ts`, so `app.useGlobalFilters()` has
no home: a filter for the whole app is an `APP_FILTER` in a module you list in
`createApp({ imports })`:

```ts
// src/errors/ErrorsModule.ts
import { Module } from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'
import { TrackerFilter } from './TrackerFilter.js'

@Module({ providers: [{ provide: APP_FILTER, useClass: TrackerFilter }] })
export class ErrorsModule {}

// bootstrap/app.ts
export default createApp({ imports: [ErrorsModule] })
```

To add something and keep Marg's answer (the JSON shape, the HTML page for browsers), **extend
`MargExceptionFilter` instead of Nest's `BaseExceptionFilter`** and call `super.catch()`.
(`BaseExceptionFilter` answers Nest's `{ statusCode, message, error }`.)

```ts
// src/errors/TrackerFilter.ts
import { type ArgumentsHost, Catch } from '@nestjs/common'
import { MargExceptionFilter } from 'marg/core'

@Catch()
export class TrackerFilter extends MargExceptionFilter {
  override catch(error: unknown, host: ArgumentsHost) {
    tracker.addBreadcrumb('error answered') // your own code first
    return super.catch(error, host)
  }
}
```

- The error is reported before your filter runs (once), so a filter never needs to report.
- A filter that writes its own answer must **keep the 422 `errors` object**: forms (the starter's
  `api()` helper) read the field errors from it. For example:

```ts
@Catch(HttpException)
export class ApiErrorFilter implements ExceptionFilter {
  catch(error: HttpException, host: ArgumentsHost) {
    const body = error.getResponse() as { message?: unknown; errors?: unknown }
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(error.getStatus())
      .json({
        message: typeof body === 'string' ? body : body.message,
        ...(typeof body === 'object' && body.errors !== undefined ? { errors: body.errors } : {}),
      })
  }
}
```

- A filter's constructor types must be real imports: `import { HttpAdapterHost } from
  '@nestjs/core'`, not `import type` (it is erased, and Nest can't inject it). A new app's Biome
  settings never change it; Marg's start-up error says so if it happens.

## Testing

```ts
test('a broken order is reported', async ({ app }) => {
  app.fakeErrors() // record reported errors instead of reporting them
  await app.postJson('/api/orders', { lines: [] })
  app.assertReported(InvalidOrder) // or (error) => error instanceof InvalidOrder && …
})

test('nothing goes wrong', async ({ app }) => {
  app.fakeErrors()
  await app.getJson('/api/posts')
  app.assertNothingReported()
})
```

- `app.assertNotReported(OutOfStock)` (or a check) is the opposite of `assertReported()`.
- A failed check lists what was reported. A failed `assertOk()` on a 500 still shows the error
  and its stack, also with `fakeErrors()`.

## Not yet

Custom error pages (your own HTML per status), throttled reports, and removing doubles.
