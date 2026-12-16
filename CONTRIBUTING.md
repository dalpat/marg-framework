# Contributing to Marg

Thank you! Small, focused pull requests are easiest to review.

## Before you start

- Read [PHILOSOPHY.md](docs/PHILOSOPHY.md): how we decide. In short: do it the Laravel way,
  check Laravel PHP, Rust and Go first, keep Nest working underneath.
- Bigger changes: open an issue first, so we agree on the design.

## Setup

Needs Node.js 24+ and pnpm (the version in `package.json` → `packageManager`).

```bash
pnpm install
pnpm build       # TypeScript 7 build + copies starter/ into the package
pnpm test        # Vitest (SQLite and the memory cache)
pnpm lint        # Biome: lint + format check
pnpm format      # Biome: fix format and lint
```

## Database tests (PostgreSQL, MySQL, Redis)

The tests always run on SQLite. To run them on the real servers too, start the throwaway ones
in `docker-compose.yml` (local images only; ports 55432, 53306, 56379):

```bash
docker compose up -d --wait
MARG_TEST_PGSQL_URL=postgres://marg:secret@127.0.0.1:55432/marg_test \
MARG_TEST_MYSQL_URL=mysql://root:secret@127.0.0.1:53306/marg_test \
MARG_TEST_REDIS_URL=redis://127.0.0.1:56379 pnpm test
docker compose down -v
```

CI runs both: see `.github/workflows/ci.yml`.

## Try your change in an app

Run `marg new` from the repo: the app links to your local package.

```bash
pnpm build
cd ..
node marg-framework/packages/marg/dist/cli/bin.js new try-it
```

After `pnpm build`, the app uses your new code. A linked app has its own copy of Nest; Marg loads
that one (`src/core/app-packages.ts`), as if it was installed in the app.

To check the "installed from npm" path, pack the package and point a new app at the tarball:

```bash
cd packages/marg && pnpm pack --pack-destination /tmp/marg-pack
TARBALL=$(ls /tmp/marg-pack/marg-*.tgz)
mkdir /tmp/cli && cd /tmp/cli && pnpm add "$TARBALL"
MARG_PACKAGE_SPEC="file:$TARBALL" node_modules/.bin/marg new smoke-app
```

`MARG_PACKAGE_SPEC` sets the app's `marg` dependency (a version, a URL or a packed file). The
installed `marg` command (`launcher/`) sets it to the package file of its GitHub release. Without
it, an installed `marg` writes `"marg": "^<version>"`.

## Changesets (every user-facing change)

```bash
pnpm changeset          # pick marg, the bump, write one line for the changelog
```

- While Marg is `0.x`: `minor` for breaking changes, `patch` for the rest.
- Commit the new file in `.changeset/` with your change.
- No changeset for docs, tests or CI only.

## Releasing (maintainers)

```bash
pnpm release --check    # the next version, nothing changes
pnpm release            # checks, lint, build, tests, version bump, commit, tag vX.Y.Z, push
```

The tag starts GitHub: `release.yml` (dist) builds the installer release, and `npm-release.yml`
publishes to npm (with the `NPM_TOKEN` secret). Never publish or tag by hand.

## Code style

- Biome formats and lints (`pnpm format`). Two spaces, single quotes, no semicolons, 100 columns.
- Short, plain English in comments, errors and docs. Error messages say what to do.
- Tests for every change (`packages/marg/tests/`).
- Keep `starter/AGENTS.md` and `docs/guide/` true when you change what apps see.

## Repo layout

```
packages/marg/   the package: src/, tests/, scripts/
starter/         the app template for marg new
docs/            guide/, DESIGN.md, PHILOSOPHY.md, research/, reviews/
spikes/          throwaway experiments
```
