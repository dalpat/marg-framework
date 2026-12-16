# AGENTS.md

Rules for working **on the Marg framework itself** (this repo). For building apps with Marg, see
`starter/AGENTS.md`: that file ships inside every new app.

## What Marg is

**Marg** (मार्ग, Sanskrit for "the way") is a Laravel-inspired NestJS framework in TypeScript.
One npm package, `marg`, with parts imported as `marg/http`, `marg/orm`, … and a `marg` CLI.
Status: **0.1 beta**.

Every change must pass these tests (from [docs/PHILOSOPHY.md](docs/PHILOSOPHY.md)):

- **A Laravel developer feels at home.** Same concepts, names and flow.
- **A Nest developer never fights Nest.** It is a real Nest app underneath; Nest code keeps working.
- **No ceremony.** No module files, no `@Injectable()`, no registration lists.
- **Typed names.** A typo is an editor error, not a run-time surprise.
- **Safe by default**, and errors name the file, the class and the fix.

## Making a design choice

1. Check how **Laravel PHP, Laravel Rust and Laravel Go** do it (official docs).
2. Present the options, a recommendation and a short why. Let the maintainer decide.
3. Record the decision in [docs/DESIGN.md](docs/DESIGN.md): the section it belongs to, plus a
   line in the "Decided" list (section 19).

Never argue that something shouldn't be built, or suggest another framework instead.

## Commands

```bash
pnpm install
pnpm build       # TypeScript 7 build + copies starter/ into the package
pnpm test        # type-checks the tests, then Vitest (SQLite, memory cache)
pnpm lint        # Biome: lint + format check
pnpm format      # Biome: fix
pnpm changeset   # a release note for every change users will notice
pnpm release     # release a new version (see "Releasing")
```

Database tests (PostgreSQL, MySQL, Redis) use the throwaway servers in `docker-compose.yml`
(local images only, ports 55432 / 53306 / 56379). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Where things are

```
packages/marg/src/
  core/        start-up, config, facades, injection (reads types from source), routes → Nest
  http/        route files, FormRequest, controllers
  validation/  the typed rule builder, Validated<…>
  db/          connections, schema builder, migrations, types from migrations, DB facade
  orm/         models, query builder, relations, factories, seeders
  auth/        sessions, CSRF, tokens, Auth facade, policies
  cache/ log/  Cache, RateLimiter, locks; Log
  testing/     marg/testing: the `app` test fixture
  console/     own commands (command())
  cli/         the marg command: new, dev, serve, build, start, make:*, migrate, …
  vite/        the marg() Vite plugin
packages/marg/tests/   Vitest tests and fixture apps
starter/               the app template for `marg new` (copied into the package by pnpm build)
docs/guide/            the user guide       docs/DESIGN.md, PHILOSOPHY.md   decisions
docs/reviews/          dated review snapshots (don't edit)
docs/agent-sessions/   local AI session transcripts (git-ignored)
```

## How to work

- **Bugs: write a failing test first**, then fix it. If a bug only shows on PostgreSQL or MySQL,
  test it there.
- **Try changes like a real user.** Build, then make an app from this checkout
  (`node packages/marg/dist/cli/bin.js new try-it` outside the repo). It links to your local
  package. Call the API like a tool such as Insomnia does too: no `Origin`, `Referer` or
  `Sec-Fetch-Site` headers.
- **Keep what apps see true:** when behaviour changes, update `docs/guide/`, `starter/AGENTS.md`
  and add a changeset (`0.x`: `minor` for breaking, `patch` for the rest).
- **Style:** Biome (two spaces, single quotes, no semicolons, 100 columns). Short, plain English
  in comments, errors and docs.
- **Ask first** before publishing to npm, pushing, or changing anything outside this repo.

## Releasing

- Only when the maintainer asks. First run `pnpm release --check`: it shows the next version.
  Tell the maintainer, and go on when they say yes.
- Then `pnpm release`. It checks main is clean and up to date, runs lint, build and tests, bumps
  the version from the changesets (changelog, `launcher/`), commits `Release vX.Y.Z`, tags
  `vX.Y.Z` and pushes both.
- The tag starts GitHub: `release.yml` (dist) builds the installer release (`install.sh`, the
  `marg` file for every system, `marg-X.Y.Z.tgz`); `npm-release.yml` publishes to npm.
- Never run `npm publish`, `changeset version` or `git tag` by hand.
- After: check both runs (`gh run list`), then test the one-liner in a clean container:
  `curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh`,
  then `marg new blog` and `marg dev`.

## Things that bite

- **Linked apps use `packages/marg/dist`.** Run `pnpm build` after a change, or apps run old code.
- **Two copies of Nest:** a linked app has its own Nest. `core/app-packages.ts` makes Marg load the
  app's copy. Test apps inside this repo never see that problem, so check from outside the repo.
- **Types are gone at run time.** Marg reads constructor and method parameter types from source
  (`core/read-source.ts`); `marg build` saves them to `dist/bootstrap/cache/injection.json`.
- **`database/types.ts` in apps is generated from migrations** (`marg db:types`), not from a live
  database.
- **CI turns colors on.** Strip ANSI codes (`stripVTControlCharacters`) before matching CLI output.
- **Timing tests** (`*-speed.test.ts`) run alone, after the others. Don't add load to them.
- **Stopping processes:** kill by PID or process group. `pkill -f` / `pgrep -f` patterns can match
  your own shell.

## Talking to the maintainer

- Lead with the result. Short sentences, plain English, scannable (headings, bullets, small tables).
- One decision at a time, with your recommendation.
- Report results as they really are: say plainly what failed or was skipped.
