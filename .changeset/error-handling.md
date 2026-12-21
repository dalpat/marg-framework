---
"marg": minor
---

Upgrading from 0.2: see docs/guide/upgrading.md.

- **One JSON shape for every error (breaking):** `{ "message": "…" }`, plus `errors` on a 422.
  Nest's `error` and `statusCode` keys are gone, so a 403 is now
  `{ "message": "This action is unauthorized." }` and `findOrFail(999)`'s 404
  `{ "message": "No Post found with id 999." }`:
  **Nest's `error` and `statusCode` keys are gone from 403 and 404 answers** (and the others).
  Nest's own exceptions get it too (`throw new BadRequestException('Bad title')` →
  `{ "message": "Bad title" }`); other keys a Nest exception carries stay. **Nest's
  `ValidationPipe` answer changes:** `message` was a list, it is now a string (the first message,
  "(and 1 more error)"), and the list moves to `messages`. A bad JSON body says "The request body
  is not valid JSON." and a body too large "The request body is too large.". An unknown route is
  404 `{ "message": "Not Found" }` (was "Cannot GET /x"). A 500 from an error that is not an HTTP
  error is `{ "message": "Server Error" }` (was "Internal server error").
- **`createApp({ errors: { report, render, dontReport } })`:** `[ErrorClass, fn]` entries, typed,
  matched with `instanceof`. Report hooks run as well as the log line; a render hook returns
  `response(body, status)` or `undefined`; `dontReport` skips both. HTTP errors below 500 are not
  reported. Hooks and an error's own `report()` get a context: the request id, method and path.
  Every error is reported once, before any filter answers it (also your own filters). An error a
  command throws runs the report hooks and writes a log line.
- **`HttpError` (marg/http):** an app's error with an HTTP status, like Laravel's
  `HttpException`: `class OutOfStock extends HttpError { override status = 409 }`, or
  `new HttpError(message, { status, headers })`. Its message shows for every status and its
  headers (`Retry-After`) reach the answer. **A `status` field on a plain error does not set the
  HTTP status (it never did: 0.2 answered 500 too): extend `HttpError`.** Errors from HTTP clients and SDKs (axios, the OpenAI
  SDK) answer 500 "Server Error" and are reported. Any error class may have `render(request)` and
  `report(context)` methods.
- **`APP_DEBUG=true` now does something:** 500 answers add `exception`, `file`, `line` and
  `trace`. **Set `APP_DEBUG=false` on every server** (the 0.2 starter's `.env.example` had it
  on). Start-up and `marg build` warn when it is on and `APP_ENV` is not `local` or `testing`.
- **Web routes answer a browser with a simple HTML error page** (escaped); `/api` always answers
  JSON, and so do web routes when the client asks for JSON.
- Your own Nest exception filters (`@UseFilters()`, `APP_FILTER`) still win over Marg's answer.
  `MargExceptionFilter` (from `marg/core`) is the base filter to extend instead of Nest's
  `BaseExceptionFilter`, to keep Marg's answer after your own code.
- A Nest start-up error about a constructor type that is gone ("argument Function at index
  [0]") now names the class and the fix (`import type` erases it). The starter's Biome settings
  no longer turn such imports into `import type` (`useImportType` is off), and the starter has
  `@types/express`.
- `marg dev` answers `/api` with 503 `{ "message": "The app is restarting." }` while the app
  restarts (it was a text 502).
- **Testing:** `app.fakeErrors()`, `app.assertReported(ErrorClass | check)`,
  `app.assertNotReported(ErrorClass | check)`, `app.assertNothingReported()`. A failed check on a
  500 still shows the error with `fakeErrors()`.
