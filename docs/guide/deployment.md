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

| Variable               | What                                                                         |
| ---------------------- | ---------------------------------------------------------------------------- |
| `APP_ENV`              | `production`                                                                 |
| `APP_DEBUG`            | `false`: errors answer `{ "message": "Server Error" }` (a warning if `true`) |
| `APP_KEY`              | signs the cookies. Required. Keep it secret. `marg key:generate --show`      |
| `APP_URL`              | your site, like `https://example.com` (cookies for `/api` only from here)    |
| `PORT`                 | default 3000                                                                 |
| `APP_TIMEZONE`         | default `UTC`: dates are stored as this time zone's wall time                |
| `TRUSTED_PROXIES`      | your load balancer (see [Behind a proxy](#behind-a-proxy)); default none     |
| `STATEFUL_DOMAINS`     | more sites whose `/api` requests use cookies (comma list)                    |
| `TRUSTED_HOSTS`        | more hosts `route()` may use for links (comma list); `APP_URL`'s always      |
| `CORS_ALLOWED_ORIGINS` | other sites whose pages may call `/api` (comma list); default every site     |
| `DB_CONNECTION`        | `sqlite`, `pgsql`, `mysql`, `mariadb`                                        |
| `DATABASE_URL`         | or `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`         |
| `DB_SSLMODE`           | TLS to the database: `require`, `verify-ca`, `verify-full` (or `?sslmode=`)  |
| `CACHE_STORE`          | `database` (default) or `redis` (`REDIS_URL`)                                |
| `LOG_FORMAT`           | `json` is handy for log services                                             |

- **Set `APP_DEBUG=false` on every server** (production, staging, any other). With `true`, a 500
  answer shows file paths and the stack trace to anyone; Marg warns at start-up and in
  `marg build` when it is on and `APP_ENV` is not `local` or `testing`.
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

Behind a load balancer or reverse proxy (nginx, Caddy, a PaaS router), tell Marg which proxies to
trust, like Laravel's `TrustProxies`:

```bash
TRUSTED_PROXIES=*                  # the proxy that connects to the app
TRUSTED_PROXIES=10.0.0.0/8,loopback # or these addresses and ranges
```

Then `request.ip()` is the client's address (from `X-Forwarded-For`), and links use the
`X-Forwarded-Proto` and `X-Forwarded-Host` the proxy sends. **Nothing is trusted by default**: a
client can't pick its own IP by sending the header itself. Without the setting, behind a proxy,
`request.ip()` is the proxy's address (the login limit is shared by everyone) and links start
with `http://`.

## Database over TLS

Add `sslmode` to `DATABASE_URL`, or set `DB_SSLMODE`:

```bash
DATABASE_URL=postgres://user:password@db.example.com:5432/my_app?sslmode=verify-full
DB_SSLROOTCERT=certs/ca.pem    # or &sslrootcert=… ; the CA, for verify-ca and verify-full
```

`require` encrypts; `verify-ca` also checks the certificate; `verify-full` also the host name.
`prefer` and `allow` are an error (Node's drivers can't fall back), and so is any other
`DATABASE_URL` parameter: Marg never ignores one silently.
