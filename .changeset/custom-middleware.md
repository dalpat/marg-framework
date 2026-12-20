---
"marg": patch
---

- **Your own middleware.** A plain class with `handle(request, next)` in `src/http/middleware/`
  (`marg make:middleware EnsureSubscribed`), with constructor injection. Attach it by class:
  `.middleware('auth', EnsureSubscribed)`, `.middleware([EnsureRole, 'admin'])` (the parameters
  are type-checked against `handle()`). Stop with `abort(403)`, answer early with
  `response(body, status)` (also on `@Res()` and `@Redirect()` routes), or change the response
  after `await next()`. A controller may return `response(body, status)` too.
- **Middleware for many routes** in `bootstrap/app.ts`:
  `createApp({ middleware: { global, api, web } })`. `marg route:list` shows each route's
  middleware in the order it runs.
- `auth` and `guest` now run in the same ordered chain (they were Nest guards). Their 401 and 403
  answers are the same, and on a route with Nest guards they still run before those guards.
