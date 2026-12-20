# Getting started

## You need

- Node.js 24 or newer
- pnpm (recommended) or npm

## Install `marg`

```bash
curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://github.com/dalpat/marg-framework/releases/latest/download/install.ps1 | iex
```

This puts one small file, `marg`, in `~/.marg/bin` and adds that folder to your PATH. Open a new
terminal (or run the `source` line it prints). Nothing else is installed, and no sudo is needed.

- Update: `marg self-update`
- Skip the PATH change: `curl … | MARG_NO_MODIFY_PATH=1 sh`
- Remove: `rm -rf ~/.marg ~/.config/marg`, then delete the `.config/marg/env.sh` line from your shell profile
  (`~/.bashrc`, `~/.zshrc` or `~/.profile`)

## Make an app

```bash
marg new my-app
cd my-app
marg dev
```

Open http://localhost:3000. You see a React page that talks to the API.

What `marg new` did:

- copied the starter into `my-app/`
- made `.env` with a fresh `APP_KEY`
- installed the packages (pnpm if you have it, else npm)
- made the SQLite database and ran the migrations

## Options

```bash
marg new my-app --database=pgsql   # sqlite (default), pgsql, mysql, mariadb
marg new my-app --auth=none        # no login endpoints (the auth core stays)
marg new my-app --frontend=none    # API only, no React
marg new my-app --git              # git repo with a first commit
marg new my-app --no-install       # skip the install
```

## One `marg` for every app

Inside an app, the installed `marg` hands over to the app's own `marg` version (in
`node_modules`). So each app keeps its version, and a `marg self-update` never breaks an old app.

Until `marg` is on npm, `marg new` takes the Marg package from the GitHub release. The app's
`package.json` then points at that file, and a one-line `.npmrc` lets npm install it.

## Try the API

```bash
curl http://localhost:3000/api/hello
# {"message":"Hello from Marg"}
```

## Add your first endpoint

```bash
marg make:model Post --all     # model, migration, factory, seeder, policy, requests, controller
marg migrate
```

`make:controller --api` (and `--all`) prints one line, `Route.apiResource('/posts', PostController)`,
and its import. Paste them into `routes/api.ts`.
Then open `src/policies/PostPolicy.ts`: every rule says no until you say who may.

## Check your work

```bash
pnpm check     # format + lint (Biome) + type checks
marg test      # the tests in tests/
```

Next: [Structure](structure.md)
