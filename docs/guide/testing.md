# Testing

```bash
marg test                        # every test, once
marg test tests/feature/posts    # some tests
marg test --watch                # again on each change
```

`marg test` runs [Vitest](https://vitest.dev). Other options go to Vitest.

## A feature test

```bash
marg make:test PostTest          # tests/feature/post.test.ts (--unit: tests/unit/)
```

```ts
// tests/feature/posts.test.ts
import { test } from 'marg/testing'
import { User } from '../../src/models/User.js'

test('a user can write a post', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.actingAs(user).postJson('/api/posts', { title: 'Hello' })

  response.assertCreated().assertJsonPath('title', 'Hello')
  await app.assertDatabaseHas('posts', { title: 'Hello', userId: user.id })
})
```

- Import `test` (and `expect`, `describe`, `vi`) from `marg/testing`.
- Each test that asks for `app` gets its **own app**: its own database transaction (undone
  after the test), memory cache, memory sessions and clock. No setup code.
- SQLite runs in memory. PostgreSQL and MySQL get one database copy per worker, made by
  `marg test`.

## Requests

- `get`, `getJson`, `post` (form), `postJson`, `put`/`putJson`, `patch`/`patchJson`,
  `delete`/`deleteJson`.
- `withHeader`, `withHeaders`, `withToken`, `withCookie`.
- The client is a browser on your own site: cookies are kept, CSRF passes.
- A second browser: `app.newBrowser()`.
- An API tool instead (no cookies): `app.asApiClient()`. `withToken()` does it too.

```ts
app.asApiClient()
const login = await app.postJson('/api/login', { email: user.email, password: 'password' })
const { token } = login.json<{ token: string }>()
;(await app.withToken(token).getJson('/api/user')).assertOk()
```

## Checks (they chain)

- Status: `assertOk`, `assertCreated`, `assertNoContent`, `assertNotFound`,
  `assertUnauthorized`, `assertForbidden`, `assertUnprocessable`, `assertTooManyRequests`,
  `assertStatus(n)`.
- Validation: `assertInvalid(['title'])`, `assertValid()`.
- JSON: `assertJson({ … })` (part), `assertExactJson`, `assertJsonPath('data.0.id', 1)`,
  `assertJsonCount(3)`.
- Other: `assertHeader`, `assertCookie`. Read: `response.json<T>()`, `response.status`.

## Auth and database

```ts
app.actingAs(user) // as a logged-in user ({ abilities: [...] } for a token)
await app.assertAuthenticated(user)
await app.assertGuest()

await app.assertDatabaseHas('posts', { title: 'Hi' })
await app.assertDatabaseMissing('posts', { title: 'Gone' })
await app.assertDatabaseCount('posts', 3)
await app.assertModelExists(post)
await app.seed() // DatabaseSeeder, or app.seed('PostSeeder')
```

## Time and logs

```ts
app.travel('25 hours') // also travelTo(date), freezeTime(), travelBack()
Log.fake()
Log.assertLogged('error', 'Payment failed')
```

Time follows the travel in timestamps, cache, sessions, tokens and the rate limiter. In app
code use `now()` from `marg/core`.

Checking an exact time-based header, like `Retry-After` on a 429? Call `app.freezeTime()` first:
otherwise a slow database can make it one second off.

## Errors

```ts
app.fakeErrors() // reported errors are recorded, not reported
app.assertReported(InvalidOrder) // or (error) => …
app.assertNotReported(OutOfStock)
app.assertNothingReported()
```

A failed check lists what was reported. See [Errors](errors.md).

## Settings

Tests use `APP_ENV=testing`, `CACHE_STORE=memory`, `SESSION_DRIVER=memory`,
`BCRYPT_ROUNDS=4`. `.env.testing` (if there) is read instead of `.env`.

Next: [CLI](cli.md)
