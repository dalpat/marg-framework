# CLI

`marg list` shows every command (yours too). `marg <command> --help` shows its options.

## Run

```bash
marg new my-app      # a new app (--database, --auth, --frontend, --git, --no-install)
marg dev             # backend + frontend on one URL, hot reload
marg serve           # backend only; restarts on changes
marg build           # production build: dist/ (and public/build/)
marg start           # run the built app
marg test            # run the tests (Vitest)
marg --version
```

## Make files (always use these)

They write the file in the right folder and never write over a file (`--force` does).

```bash
marg make:model Post --all          # model + migration, factory, seeder, policy, requests, controller
marg make:model Post -mfsc          # pick: -m migration, -f factory, -s seeder, -c controller,
                                    #       -p policy, -R requests, --api
marg make:controller PostController --api     # or --resource (7 methods), --model=Post
marg make:model Comment --all --parent=Post   # nested: /posts/:post/comments, scoped to the post
marg make:request StorePostRequest
marg make:middleware EnsureSubscribed   # src/http/middleware: handle(request, next)
marg make:policy PostPolicy --model=Post
marg make:test PostTest             # --unit for tests/unit
marg make:command PrunePosts        # the command posts:prune (--command=posts:sitemap to pick)
marg make:migration create_posts_table
marg make:seeder PostSeeder
marg make:factory PostFactory
marg stub:publish                   # copy the templates to stubs/; make: then uses yours
```

Routes are never added for you: `make:controller --api` prints the line for `routes/api.ts`
(`Route.apiResource('/posts', PostController)`).

## Database

```bash
marg migrate                  # --seed, --force (production)
marg migrate:status
marg migrate:rollback         # --step=2
marg migrate:fresh            # drops every table; --seed
marg db:types                 # database/types.ts from the migrations (--check, --from-database)
marg db:seed                  # DatabaseSeeder, or: marg db:seed PostSeeder
```

## Other

```bash
marg route:list               # --path=posts, --method=GET, --json
marg route:types              # routes/types.ts: the route names, for route() (--check)
marg key:generate             # new APP_KEY (logs everyone out); --show prints one
marg auth:prune-tokens        # delete expired API tokens (--hours=24)
marg cache:clear              # or: marg cache:clear redis
marg cache:prune              # expired items (database store)
```

## Your own commands

```ts
// src/console/PrunePosts.ts (marg make:command PrunePosts)
import { command, option } from 'marg/console'

export default command('posts:prune', {
  description: 'Delete old drafts',
  options: {
    days: option.number().default(30).short('d'),
    dryRun: option.boolean(), // --dry-run
  },
  async handle({ days, dryRun }, console) {
    if (dryRun) return console.info(`Would prune posts older than ${days} days`)
    console.success('Done')
  },
})
```

```bash
marg posts:prune --days=90
```

- Found automatically in `src/console/`. One `export default command(…)` per file.
- Input is typed and checked. Bad input stops with exit code 2.
- Models, `DB`, `Config`, `Cache` and `Log` work inside (the app runs without HTTP).
- Questions: `console.ask`, `secret`, `confirm`, `choice`. Output: `info`, `success`, `warn`,
  `error`, `table`.

## One `marg` for every app

The installed `marg` ([Getting started](getting-started.md#install-marg)) hands over to the app's
own `marg` inside an app folder. Outside an app it only does `marg new`, `marg self-update` and
`marg --version`. Without it, use `pnpm marg …` or the `package.json` scripts (`pnpm dev`,
`pnpm test`).

Next: [Deployment](deployment.md)
