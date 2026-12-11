# Getting started

## You need

- Node.js 24 or newer
- pnpm (recommended) or npm

## Make an app

```bash
npx marg@latest new my-app
cd my-app
pnpm dev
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

## Install `marg` once (optional)

```bash
npm install -g marg
marg new my-app
```

Inside an app, the global `marg` hands over to the app's own `marg` version. So each app keeps
its version, and a global update never breaks an old app.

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

`make:controller --api` (and `--all`) prints the routes. Paste them into `routes/api.ts`.
Then open `src/policies/PostPolicy.ts`: every rule says no until you say who may.

## Check your work

```bash
pnpm check     # format + lint (Biome) + type checks
marg test      # the tests in tests/
```

Next: [Structure](structure.md)
