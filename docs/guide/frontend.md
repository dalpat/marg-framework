# Frontend

React + TypeScript + Vite + Tailwind, in the same repo and `package.json` as the backend.
One URL in development, one server in production.

## Where things go

```
resources/js/main.tsx      starts the app
resources/js/App.tsx       the page
resources/js/lib/api.ts    api(): calls your API (your code; change it as you like)
resources/css/app.css      styles (Tailwind)
resources/views/app.html   the HTML page
vite.config.ts             plugins: marg(), react(), tailwindcss()
```

- Imports in `resources/js/` have no `.js` ending (Vite resolves them).
- It has its own `resources/js/tsconfig.json`. The backend never compiles these files.

## Develop

```bash
marg dev        # or: pnpm dev
```

Open http://localhost:3000 (`PORT`).

- Your routes reach Nest. Vite serves the frontend with hot reload.
- The backend restarts on changes; hot reload keeps working.
- Cookies and CSRF work exactly as in production.

## Call the API

```ts
import { ApiError, api } from './lib/api'

const user = await api<User>('/api/user')
await api('/api/posts', { body: { title } }) // a body means POST
await api(`/api/posts/${id}`, { method: 'DELETE' })

try {
  await api('/api/login', { body: { email, password } })
} catch (error) {
  if (error instanceof ApiError && error.status === 422) {
    console.log(error.body?.errors?.email)
  }
}
```

`fetch`, axios or TanStack Query work too. Send the `XSRF-TOKEN` cookie's value as the
`X-XSRF-TOKEN` header on POST, PUT, PATCH and DELETE (axios does this by itself).

## Client-side routes

A page request (`GET /dashboard`) that no route takes gets the app. So React Router and friends
work. Unknown `/api/...` paths stay JSON 404s.

Only a request that asks for HTML (a browser: `Accept: text/html`) gets the page: `curl
http://localhost:3000/` (`Accept: */*`) gets a JSON 404 `{ "message": "Not Found" }`.

## Build and deploy

```bash
marg build      # backend → dist/, frontend → public/build/
marg start      # one server for both
```

Hashed files in `public/build/` are cached for a year. See [Deployment](deployment.md).

## No frontend

Make the app with `marg new my-app --frontend=none`. `marg dev` then works like `marg serve`.

## Later

Vue, Svelte and Inertia starters. Login and register screens.

Next: [Testing](testing.md)
