---
"marg": patch
---

- **Security: CSRF is now checked before the controller for every stateful request.** What was
  wrong: a request with no session cookie skipped the check, and a login was checked only inside
  `Auth.login()`, after the controller had run. So a request from a `STATEFUL_DOMAINS` host without
  the token could create a user with `POST /api/register` (then get 403), guest-only routes were
  not checked at all, and a `POST` to a `routes/web.ts` route needed no token without a cookie.
- Now, like Laravel's web routes and Sanctum, every request that uses cookies (`routes/web.ts`, a
  Nest `@Controller()` outside `/api`, `/api` from your own site), any method except `GET`, `HEAD`
  and `OPTIONS`, needs `Sec-Fetch-Site: same-origin` or the right `X-XSRF-TOKEN` header, cookie or
  not. It is checked before route middleware (a refused request does not count toward a
  throttle), request classes and the controller. The 403 "CSRF token mismatch" answer is the same.
- **Webhooks and other calls from servers to paths outside `/api` now get 403.** Move them to
  `routes/api.ts` (no CSRF there), or list their paths:
  `createApp({ csrf: { except: ['webhooks/*'] } })`. Such a refused call logs a warning that says
  so. Test them with `app.asApiClient()`: the default test client passes CSRF like your own page.
- Frontend pages (`marg dev`, and the built page) now set the `XSRF-TOKEN` cookie, so the first
  `api()` `POST` works in browsers that send no `Sec-Fetch-Site` (plain HTTP on a host that is not
  localhost, Safari before 16.4). curl to a `routes/web.ts` route needs the token too.
- **A Bearer header no longer changes CSRF or cookies.** Before, any `Authorization: Bearer …`
  header (even junk) skipped the CSRF check on `routes/web.ts` and on `/api` from your own site,
  and a login from your own page that still sent an old token got neither a cookie nor a token.
  Now, like Laravel and Sanctum, only whether the request is stateful decides: your own pages are
  CSRF-checked and get a cookie session, Bearer or not (the session counts first, then the token).
  API tools, mobile apps and other sites are not stateful: no CSRF, as before.
- `marg route:list` has a `Kind` column (`web` or `api`, and `no CSRF` for `csrf.except` paths);
  `--json` has `kind` and `csrfExcept`.
