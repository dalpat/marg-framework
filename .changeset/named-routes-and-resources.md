---
"marg": patch
---

Upgrading from 0.2: see docs/guide/upgrading.md.

- **Resource routes:** `Route.apiResource('/posts', PostController)` gives index, store, show,
  update and destroy; `Route.resource()` adds create and edit. Only the methods the controller has
  get a route; a controller with none of them (or a typo like `destory()`) stops start-up.
  Laravel's paths and names (`posts.index` …), `.only([…])`, `.except([…])` (typed),
  `.middleware(…)`, groups, nested resources (`'/posts.comments'`), `.shallow()` and
  `.parameters({ posts: 'article' })`.
- **PATCH now reaches `update`:** one controller method may take PUT and PATCH on the same path
  (other pairs are still an error).
- **Named routes:** `.name('user')`, `Route.group({ name: 'admin.' })`, and
  `route('posts.show', { post: 1 })` from `marg/http`. The URL takes the request's scheme and host
  only when the host is trusted (`APP_URL`'s host and subdomains, `STATEFUL_DOMAINS`, the new
  `TRUSTED_HOSTS`), else `APP_URL`; in a test, the app under test's URL. `{ absolute: false }`
  gives the path; extra parameters become the query string; objects are refused. The starter's
  auth routes are named (`login`, `register`, `logout`, `user`, `tokens.*`).
- **Typed names:** a wrong name or a missing parameter is a TypeScript error. The names come from
  the new `routes/types.ts` (commit it): `marg serve` and `marg dev` keep it up to date,
  `marg route:types` writes it, and `marg route:types --check`, `pnpm check` and `marg build` fail
  when it is out of date. Apps made before this have no file and keep working; run
  `marg route:types` once you name a route.
- **Routing is now by specificity:** the most specific route wins, whatever the order (a fixed
  segment beats a parameter, a parameter beats a wildcard), across all controllers and both route
  files. Before, the first route registered won. **Two equally specific routes that match the same
  URL now stop start-up**, naming both.
- **New start-up checks:** a `@Param('x')` that a route path does not have; an optional parameter
  written `:year?` (write `{/:year}`); a controller method whose parameters Marg can't read and
  that no Nest decorator fills (it was only a warning).
- **Fixes:** two controllers that inherit a method from one base class now each get their own
  routes (before, they shared the last one's); an inherited method with a request class now runs
  its `authorize()` and validation (before, it got `undefined`); `/posts/create` reaches `create()`
  whatever the order of the class's methods.
- `marg route:list` has a Name column (`name` in `--json`), shows `PUT|PATCH` for a resource's
  update, and lists `/posts/create` before `/posts/:post`.
- `marg make:controller X --resource` writes all seven methods. `make:controller --api` and
  `make:model --all` now print one `Route.apiResource(...)` line instead of five routes. A
  generated `destroy()` returns nothing (the answer is 204).
- `page.map(fn)` on a paginator changes the items and keeps the page links and URLs.
