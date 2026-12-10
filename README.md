# Marg

**Marg** (Hindi for "the path, the way") brings the Laravel way of working to [NestJS](https://nestjs.com).
Inspired by Laravel. Built on NestJS. Written in TypeScript.

> Status: early work. Nothing is usable yet.

- [Philosophy](docs/PHILOSOPHY.md): how we think and decide
- [Design](docs/DESIGN.md): what we build

## Working on this repo

Needs Node.js 24+ and pnpm.

```bash
pnpm install
pnpm build       # build all packages (TypeScript 7)
pnpm test        # run tests (Vitest)
pnpm lint        # lint and format check (Biome)
```

The database tests always run on SQLite (and the cache tests on the memory store). To run them
on PostgreSQL, MySQL and Redis too, start the throwaway servers in `docker-compose.yml` (local
images only, ports 55432, 53306 and 56379):

```bash
docker compose up -d --wait
MARG_TEST_PGSQL_URL=postgres://marg:secret@127.0.0.1:55432/marg_test \
MARG_TEST_MYSQL_URL=mysql://root:secret@127.0.0.1:53306/marg_test \
MARG_TEST_REDIS_URL=redis://127.0.0.1:56379 pnpm test
docker compose down -v
```

## Repo layout

```
packages/   packages/marg: the one published package (imported as marg/http, marg/db, …)
starter/    the app template used by `marg new` (copied into the package at build time)
docs/       design, philosophy and research
spikes/     throwaway experiments (not part of the framework)
```

## License

MIT
