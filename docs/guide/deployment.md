# Deployment

One server runs the API and the frontend.

## Build

```bash
marg build
```

- Checks `database/types.ts` against the migrations, then type-checks.
- Backend → `dist/` (with the injection list, so production needs no parser).
- Loads the built app (it starts no server) and checks that every constructor and controller
  parameter can be filled.
- Frontend → `public/build/`.

## What the server needs

```
dist/  public/  package.json  pnpm-lock.yaml  .env (or real environment variables)
```

```bash
pnpm install --prod --frozen-lockfile
marg migrate --force          # --force: no question in production
marg start                    # listens on PORT
```

`marg migrate` on the server runs the compiled migrations in `dist/`.

## Environment

| Variable           | What                                                                      |
| ------------------ | ------------------------------------------------------------------------- |
| `APP_ENV`          | `production`                                                              |
| `APP_KEY`          | signs the cookies. Required. Keep it secret. `marg key:generate --show`   |
| `APP_URL`          | your site, like `https://example.com` (cookies for `/api` only from here) |
| `PORT`             | default 3000                                                              |
| `STATEFUL_DOMAINS` | more sites whose `/api` requests use cookies (comma list)                 |
| `DB_CONNECTION`    | `sqlite`, `pgsql`, `mysql`, `mariadb`                                     |
| `DATABASE_URL`     | or `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`      |
| `CACHE_STORE`      | `database` (default) or `redis` (`REDIS_URL`)                             |
| `LOG_FORMAT`       | `json` is handy for log services                                          |

- Real environment variables win over `.env`.
- Changing `APP_KEY` logs everyone out.
- In production, session cookies are `Secure` (HTTPS only). Set `SESSION_SECURE_COOKIE=false`
  only to try a build over plain HTTP.
- Bad or missing config stops start-up with one list of every problem.

## Checklist

1. `marg build` (in CI or on the server)
2. Set the environment (above)
3. `pnpm install --prod --frozen-lockfile`
4. `marg migrate --force`
5. `marg start` (under systemd, Docker, PM2, … that restarts it)
6. Now and then: `marg auth:prune-tokens`, `marg cache:prune`

Seeding in production needs `@faker-js/faker` (a dev dependency) if your seeders use factories.

## Behind a proxy

Marg 0.1 has **no trust-proxy setting yet**. Behind a load balancer or reverse proxy (nginx,
Caddy, a PaaS router):

- `request.ip` (and `this.ip()`) is the proxy's address. The login limit (5 a minute per
  email + IP) is then shared by everyone using that email.
- Page links in paginated answers use the request's `Host` and `http://`.

Terminate HTTPS at the proxy and pass the `Host` header through. A setting for this is planned.
