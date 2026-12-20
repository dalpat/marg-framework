/**
 * marg/testing on a small app (fixtures/testing-app), with SQLite in memory: the `app` fixture,
 * requests, every response check, auth, the database helpers, time travel and `Log.fake()`.
 * testing-databases.test.ts runs the database part on PostgreSQL and MySQL too.
 */
import { join } from 'node:path'
import { Config, now } from '../src/core/index.js'
import { DB } from '../src/db/index.js'
import { route } from '../src/http/index.js'
import { Log } from '../src/log/index.js'
import { describe, expect, test } from '../src/testing/index.js'
import PostSeeder from './fixtures/testing-app/database/seeders/PostSeeder.js'
import { Post } from './fixtures/testing-app/src/models/Post.js'
import { User } from './fixtures/testing-app/src/models/User.js'

test.override({ appFolder: join(import.meta.dirname, 'fixtures/testing-app') })

/** The message of what `check` throws. */
async function failure(check: () => unknown): Promise<string> {
  try {
    await check()
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('Expected the check to fail, but it passed.')
}

test('route() in a test gives the URL of the app under test, as the app does', async ({ app }) => {
  expect(route('testing.link', { post: 5 })).toBe(`${app.url}/api/links/5`)
  ;(await app.get('/api/links/5')).assertJsonPath('url', route('testing.link', { post: 5 }))
})

describe('each test gets its own app', () => {
  test('the first test leaves rows, cookies, cache and a moved clock behind', async ({ app }) => {
    const user = await User.factory().create({ email: 'first@example.com' })
    await Post.factory().create({ userId: user.id, title: 'From the first test' })
    ;(
      await app.postJson('/api/login', { email: 'first@example.com', password: 'password' })
    ).assertOk()
    ;(await app.postJson('/api/remember?value=first')).assertCreated()
    await app.assertAuthenticated(user)
    await app.assertDatabaseCount('posts', 1)
    app.travel('10 days')
  })

  test('the second test sees none of it', async ({ app }) => {
    await app.assertDatabaseEmpty('users')
    await app.assertDatabaseEmpty('posts')
    await app.assertGuest()
    ;(await app.getJson('/api/recall')).assertOk().assertExactJson({ value: null })
    expect(Math.abs(now().getTime() - Date.now())).toBeLessThan(5_000)
  })

  test('the test settings are used: APP_ENV=testing, memory cache and sessions', async ({
    app,
  }) => {
    expect(process.env.APP_ENV).toBe('testing')
    expect(process.env.CACHE_STORE).toBe('memory')
    expect(process.env.SESSION_DRIVER).toBe('memory')
    expect(Config.cache.default).toBe('memory')
    expect(Config.app.env).toBe('testing')
    expect(app.nest).toBeDefined()
    expect(app.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  test('a unit test (no `app`) starts nothing', () => {
    expect(() => DB.kysely()).toThrow(/not ready/)
  })
})

describe('requests', () => {
  test('JSON requests: getJson, postJson, deleteJson', async ({ app }) => {
    const user = await User.factory().create()
    const created = await app.actingAs(user).postJson('/api/posts', { title: 'Hi', body: 'There' })
    created.assertCreated().assertJsonPath('title', 'Hi')
    const id = created.json<{ id: number }>().id

    ;(await app.getJson(`/api/posts/${id}`)).assertOk().assertJson({ id, title: 'Hi' })
    ;(await app.deleteJson(`/api/posts/${id}`)).assertNoContent()
    ;(await app.getJson(`/api/posts/${id}`)).assertNotFound()
  })

  test('form requests (post) send form fields, like an HTML form', async ({ app }) => {
    const user = await User.factory().create()
    const response = await app.actingAs(user).post('/api/posts', { title: 'From a form' })
    response.assertCreated()
    await app.assertDatabaseHas('posts', { title: 'From a form', userId: user.id })
  })

  test('withHeader and withToken are sent with every later request', async ({ app }) => {
    const user = await User.factory().create()
    const { plainTextToken } = await user.createToken('phone', ['posts:read'])
    app.withToken(plainTextToken).withHeaders({ 'X-Request-Id': 'test-123' })
    ;(await app.getJson('/api/user'))
      .assertOk()
      .assertJson({ id: user.id, canRead: true })
      .assertHeader('X-Request-Id', 'test-123')
    ;(await app.getJson('/api/user')).assertOk()
  })

  test('cookies are kept between requests, like a browser', async ({ app }) => {
    const user = await User.factory().create()
    const login = await app.postJson('/api/login', { email: user.email, password: 'password' })
    login.assertOk().assertCookie('marg_session').assertCookie('XSRF-TOKEN')
    // The session cookie logs the next request in.
    ;(await app.getJson('/api/user')).assertOk().assertJsonPath('id', user.id)
    // A second browser has its own cookies.
    ;(await app.newBrowser().getJson('/api/user')).assertUnauthorized()
  })

  test('CSRF passes on its own, and is not switched off', async ({ app }) => {
    const user = await User.factory().create()
    ;(await app.postJson('/api/login', { email: user.email, password: 'password' })).assertOk()
    // A cookie request that writes: same-origin, so it passes.
    ;(await app.postJson('/api/posts', { title: 'Mine' })).assertCreated()
    // From the app's own origin, but not same-origin and with a wrong token: refused.
    const forged = await app.postJson(
      '/api/posts',
      { title: 'Forged' },
      { 'Sec-Fetch-Site': 'same-site', 'X-XSRF-TOKEN': 'forged' },
    )
    forged.assertForbidden()
    expect(forged.json<{ message: string }>().message).toMatch(/^CSRF token mismatch\. /)
    // Another site's Origin: the cookies don't count there (stateless), so it is a guest.
    const otherSite = await app.postJson(
      '/api/posts',
      { title: 'Forged' },
      { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    )
    otherSite.assertUnauthorized()
    await app.assertDatabaseMissing('posts', { title: 'Forged' })
  })

  test('asApiClient: /api is stateless, like Insomnia: cookies ignored, none set, no CSRF', async ({
    app,
  }) => {
    const user = await User.factory().create()
    const credentials = { email: user.email, password: 'password' }
    ;(await app.postJson('/api/login', credentials)).assertOk().assertCookie('marg_session')
    await app.assertAuthenticated(user)

    app.asApiClient()
    // It still sends the session cookie, but /api ignores it.
    await app.assertGuest()
    ;(await app.getJson('/api/user')).assertUnauthorized()
    ;(await app.postJson('/api/logout')).assertUnauthorized() // 401, not a CSRF 403
    const login = await app.postJson('/api/login', credentials)
    login.assertOk()
    expect(login.headers.getSetCookie()).toEqual([])
    ;(await app.getJson('/api/user')).assertUnauthorized()

    const { plainTextToken } = await user.createToken('insomnia')
    ;(await app.withToken(plainTextToken).postJson('/api/posts', { title: 'Hi' })).assertCreated()
  })

  test('withToken makes an API client; a new browser is a browser again', async ({ app }) => {
    const user = await User.factory().create()
    const { plainTextToken } = await user.createToken('cli')
    const response = await app.withToken(plainTextToken).getJson('/api/user')
    response.assertOk()
    expect(response.headers.getSetCookie()).toEqual([])
    ;(await app.newBrowser().postJson('/api/login', { email: user.email, password: 'password' }))
      .assertOk()
      .assertCookie('marg_session')
  })

  test('withCookie sends a cookie', async ({ app }) => {
    ;(await app.withCookie('marg_session', 'not-signed').getJson('/api/user')).assertUnauthorized()
  })
})

describe('response checks pass, and fail with the status and the body', () => {
  test('status checks', async ({ app }) => {
    const user = await User.factory().create()
    const ok = await app.getJson('/api/posts')
    ok.assertOk().assertStatus(200).assertSuccessful()
    ;(await app.getJson('/api/posts/999')).assertNotFound()
    ;(await app.getJson('/api/user')).assertUnauthorized()
    ;(await app.postJson('/api/posts', {})).assertUnauthorized()
    ;(await app.actingAs(user).postJson('/api/posts', {})).assertUnprocessable()

    const message = await failure(() => ok.assertCreated())
    expect(message).toContain('Expected status 201 Created, but got 200 OK.')
    expect(message).toContain('GET /api/posts → 200 OK')
    expect(message).toContain('[]')
    expect(await failure(() => ok.assertNoContent())).toContain('Expected status 204 No Content')
    expect(await failure(() => ok.assertForbidden())).toContain('403 Forbidden')
    expect(await failure(() => ok.assertNotFound())).toContain('404 Not Found')
    expect(await failure(() => ok.assertUnauthorized())).toContain('401 Unauthorized')
    expect(await failure(() => ok.assertUnprocessable())).toContain('422 Unprocessable')
    expect(await failure(() => ok.assertTooManyRequests())).toContain('429 Too Many Requests')
    const notFound = await app.getJson('/api/posts/999')
    expect(await failure(() => notFound.assertOk())).toContain('"message":')
    expect(await failure(() => notFound.assertSuccessful())).toContain(
      'Expected a successful status',
    )
  })

  test('assertTooManyRequests (the rate limiter)', async ({ app }) => {
    ;(await app.getJson('/api/limited')).assertOk()
    ;(await app.getJson('/api/limited')).assertOk()
    ;(await app.getJson('/api/limited')).assertTooManyRequests().assertHeader('Retry-After')
  })

  test('assertInvalid and assertValid', async ({ app }) => {
    const user = await User.factory().create()
    const response = await app.actingAs(user).postJson('/api/posts', { body: 'no title' })
    response
      .assertInvalid(['title'])
      .assertInvalid('title')
      .assertInvalid({ title: 'required' })
      .assertValid(['body'])

    expect(await failure(() => response.assertInvalid(['body']))).toContain(
      "Expected a validation error for 'body', but it has none.",
    )
    expect(await failure(() => response.assertInvalid({ title: 'too long' }))).toContain(
      `Expected a validation error for 'title' containing "too long", but its messages are:`,
    )
    expect(await failure(() => response.assertValid())).toContain(
      'Expected no validation errors, but got some for: title.',
    )
    const created = await app.postJson('/api/posts', { title: 'Fine' })
    created.assertValid()
    expect(await failure(() => created.assertInvalid(['title']))).toContain(
      'Expected status 422 Unprocessable Entity, but got 201 Created.',
    )
  })

  test('JSON checks', async ({ app }) => {
    const user = await User.factory().create()
    await Post.factory().count(3).create({ userId: user.id })
    const response = await app.getJson('/api/posts')
    const first = response.json<{ id: number; title: string }[]>()[0]
    response
      .assertJsonCount(3)
      .assertJsonPath('0.userId', user.id)
      .assertJsonPath('0.id', (id: unknown) => typeof id === 'number')
      .assertJson([{ userId: user.id }, { userId: user.id }, { userId: user.id }])
    expect(response.json('0.title')).toBe(first?.title)
    expect(response.body).toEqual(response.json())
    expect(response.status).toBe(200)

    const posted = await app.actingAs(user).postJson('/api/posts', { title: 'Exact' })
    const post = posted.json<Record<string, unknown>>()
    posted.assertExactJson(post).assertJsonCount(Object.keys(post).length)

    expect(await failure(() => posted.assertJsonPath('title', 'Other'))).toContain(
      "The JSON at 'title' is not the expected value.",
    )
    expect(await failure(() => posted.assertJsonPath('missing.path', 1))).toContain(
      "The JSON has no 'missing.path'.",
    )
    expect(await failure(() => posted.assertJsonPath('id', () => false))).toContain(
      "The check for 'id' failed.",
    )
    expect(await failure(() => posted.assertJson({ title: 'Other' }))).toContain(
      'The JSON does not contain the expected values.',
    )
    expect(await failure(() => posted.assertExactJson({ title: 'Exact' }))).toContain(
      'The JSON is not exactly the expected JSON.',
    )
    expect(await failure(() => response.assertJsonCount(2))).toContain(
      'The JSON has 3 items, not 2.',
    )
    expect(await failure(() => posted.assertJsonCount(1, 'title'))).toContain(
      "The JSON at 'title' is not a list",
    )
  })

  test('header and cookie checks', async ({ app }) => {
    const response = await app.getJson('/api/posts')
    response.assertHeader('Content-Type', 'application/json; charset=utf-8')
    expect(await failure(() => response.assertHeader('X-Missing'))).toContain(
      "Expected the header 'X-Missing', but the response has none.",
    )
    expect(await failure(() => response.assertHeader('Content-Type', 'text/plain'))).toContain(
      `Expected the header 'Content-Type' to be "text/plain"`,
    )
    expect(await failure(() => response.assertCookie('missing'))).toContain(
      "Expected the response to set the cookie 'missing'.",
    )
    const user = await User.factory().create()
    const login = await app.postJson('/api/login', { email: user.email, password: 'password' })
    const xsrf = login.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('XSRF-TOKEN='))
      ?.split(';')[0]
      ?.slice('XSRF-TOKEN='.length)
    login.assertCookie('XSRF-TOKEN', decodeURIComponent(xsrf ?? ''))
    expect(await failure(() => login.assertCookie('XSRF-TOKEN', 'other'))).toContain(
      `Expected the cookie 'XSRF-TOKEN' to be "other"`,
    )
  })

  test('a server error shows what the app logged, with the stack', async ({ app }) => {
    const response = await app.getJson('/api/broken')
    const message = await failure(() => response.assertOk())
    expect(message).toContain('Expected status 200 OK, but got 500 Internal Server Error.')
    expect(message).toContain('The app logged:')
    expect(message).toContain('ERROR: The database fell over')
    expect(message).toContain('ToolController')
  })

  test("a failed check's stack starts at the test, not inside marg/testing", async ({ app }) => {
    const response = await app.getJson('/api/posts')
    try {
      response.assertNotFound()
    } catch (error) {
      const stack = (error as Error).stack ?? ''
      expect(stack).toContain('testing-app.test.ts')
      expect(stack).not.toContain('test-response.ts')
      return
    }
    throw new Error('assertNotFound passed')
  })
})

describe('auth', () => {
  test('actingAs logs requests in, with no login', async ({ app }) => {
    const user = await User.factory().create()
    await app.assertGuest()
    app.actingAs(user)
    await app.assertAuthenticated()
    await app.assertAuthenticated(user)
    ;(await app.getJson('/api/user')).assertOk().assertJson({ id: user.id, canRead: true })

    const other = await User.factory().create()
    expect(await failure(() => app.assertAuthenticated(other))).toContain(
      `Expected User ${other.id} to be logged in, but User ${user.id} is.`,
    )
    expect(await failure(() => app.assertGuest())).toContain(
      `Expected a guest, but User ${user.id} is logged in.`,
    )
    // Auth.logout() ends it, like Laravel.
    ;(await app.postJson('/api/logout')).assertNoContent()
    await app.assertGuest()
    ;(await app.getJson('/api/user')).assertUnauthorized()
    expect(await failure(() => app.assertAuthenticated())).toContain(
      'Expected a logged-in user, but the client is a guest.',
    )
  })

  test('actingAs with abilities acts through a token', async ({ app }) => {
    const user = await User.factory().create()
    ;(await app.actingAs(user, { abilities: ['posts:write'] }).getJson('/api/user'))
      .assertOk()
      .assertJson({ canRead: false })
    ;(await app.actingAs(user, { abilities: ['posts:read'] }).getJson('/api/user')).assertJson({
      canRead: true,
    })
  })

  test('session login and logout', async ({ app }) => {
    const user = await User.factory().create()
    ;(await app.postJson('/api/login', { email: user.email, password: 'wrong' })).assertInvalid({
      email: 'do not match',
    })
    await app.assertGuest()
    ;(await app.postJson('/api/login', { email: user.email, password: 'password' })).assertOk()
    await app.assertAuthenticated(user)
    ;(await app.postJson('/api/logout')).assertNoContent()
    await app.assertGuest()
  })

  test('API token login (withToken)', async ({ app }) => {
    const user = await User.factory().create()
    const { plainTextToken } = await user.createToken('cli', ['posts:read'])
    await app.withToken(plainTextToken).assertAuthenticated(user)
    ;(await app.getJson('/api/user')).assertOk().assertJson({ canRead: true })
    await app.newBrowser().withToken('1|wrong').assertGuest()
  })
})

describe('database helpers', () => {
  test('factories write in the test transaction; the checks see it', async ({ app }) => {
    const user = await User.factory().create({ name: 'Asha' })
    const post = await Post.factory().create({ userId: user.id, title: 'Hello' })

    await app.assertDatabaseHas('users', { name: 'Asha', emailVerifiedAt: user.emailVerifiedAt })
    await app.assertDatabaseHas('posts', { title: 'Hello', userId: user.id, editorId: null })
    await app.assertDatabaseMissing('posts', { title: 'Goodbye' })
    await app.assertDatabaseCount('posts', 1)
    await app.assertModelExists(post)
    await post.delete()
    await app.assertModelMissing(post)
    await app.assertDatabaseEmpty('posts')

    expect(await failure(() => app.assertDatabaseHas('users', { name: 'Ravi' }))).toContain(
      `Expected a row in 'users' with {"name":"Ravi"}, but there is none.\n\nRows in 'users' (up to 5):\n  {"id":${user.id},"name":"Asha"`,
    )
    expect(await failure(() => app.assertDatabaseMissing('users', { name: 'Asha' }))).toContain(
      `Expected no row in 'users' with {"name":"Asha"}, but there is 1.`,
    )
    expect(await failure(() => app.assertDatabaseCount('users', 3))).toContain(
      "Expected 3 rows in 'users', but there are 1.",
    )
    expect(await failure(() => app.assertDatabaseEmpty('users'))).toContain(
      "Expected 'users' to be empty, but it has 1 rows.",
    )
    expect(await failure(() => app.assertModelExists(post))).toContain(
      `Expected Post ${post.id} to exist in 'posts', but it does not.`,
    )
    expect(await failure(() => app.assertModelMissing(user))).toContain(
      `Expected User ${user.id} to be gone from 'users', but it is still there.`,
    )
    expect(await failure(() => app.assertDatabaseHas('posts', { nope: 1 } as never))).toContain(
      "has no column 'nope'",
    )
  })

  test('seed() runs DatabaseSeeder, a seeder by name, or an imported one', async ({ app }) => {
    await app.seed()
    await app.assertDatabaseHas('users', { email: 'test@example.com' })
    await app.assertDatabaseCount('posts', 2)
    await app.seed('PostSeeder')
    await app.assertDatabaseCount('posts', 4)
    await app.seed(PostSeeder)
    await app.assertDatabaseCount('posts', 6)
    await expect(app.seed('MissingSeeder')).rejects.toThrow(
      'There is no seeder database/seeders/MissingSeeder.ts. The seeders are: DatabaseSeeder, PostSeeder.',
    )
  })

  test('DB.transaction() inside a test becomes a savepoint', async ({ app }) => {
    const user = await User.factory().create()
    ;(await app.actingAs(user).postJson('/api/posts-nested'))
      .assertCreated()
      .assertExactJson({ titles: ['kept'] })
    await expect(
      DB.transaction(async () => {
        await Post.create({ title: 'thrown away', userId: user.id })
        throw new Error('no')
      }),
    ).rejects.toThrow('no')
    await app.assertDatabaseMissing('posts', { title: 'thrown away' })
  })
})

describe('time travel', () => {
  test('travelTo sets the clock and stops it: timestamps and now() see it', async ({ app }) => {
    const date = new Date('2030-01-02T03:04:05.000Z')
    app.travelTo(date)
    expect(now()).toEqual(date)
    const user = await User.factory().create()
    expect(user.createdAt).toEqual(date)
    ;(await app.getJson('/api/time')).assertExactJson({ now: date.toISOString() })

    app.travel('1 day')
    expect(now()).toEqual(new Date('2030-01-03T03:04:05.000Z'))
    app.travel('-2 hours')
    expect(now()).toEqual(new Date('2030-01-03T01:04:05.000Z'))
    app.travelBack()
    expect(Math.abs(now().getTime() - Date.now())).toBeLessThan(1_000)
  })

  test('freezeTime stops the clock', async ({ app }) => {
    app.freezeTime()
    const frozen = now()
    await new Promise((done) => setTimeout(done, 20))
    expect(now()).toEqual(frozen)
  })

  test('cache items expire', async ({ app }) => {
    ;(await app.postJson('/api/remember?value=soon-gone')).assertCreated()
    app.travel('59 minutes')
    ;(await app.getJson('/api/recall')).assertJson({ value: 'soon-gone' })
    app.travel('2 minutes')
    ;(await app.getJson('/api/recall')).assertJson({ value: null })
  })

  test('the rate limiter window ends', async ({ app }) => {
    ;(await app.getJson('/api/limited')).assertOk()
    ;(await app.getJson('/api/limited')).assertOk()
    ;(await app.getJson('/api/limited')).assertTooManyRequests()
    app.travel('61 seconds')
    ;(await app.getJson('/api/limited')).assertOk()
  })

  test('API tokens expire', async ({ app }) => {
    const user = await User.factory().create()
    const { plainTextToken } = await user.createToken('short', ['*'], {
      expiresAt: new Date(now().getTime() + 60 * 60 * 1000),
    })
    app.withToken(plainTextToken)
    ;(await app.getJson('/api/user')).assertOk()
    app.travel('2 hours')
    ;(await app.getJson('/api/user')).assertUnauthorized()
  })

  test('sessions expire (and the session cookie with them)', async ({ app }) => {
    const user = await User.factory().create()
    ;(await app.postJson('/api/login', { email: user.email, password: 'password' })).assertOk()
    app.travel('119 minutes')
    await app.assertAuthenticated(user)
    // Each request counts as activity: the session lives 120 minutes after the last one.
    ;(await app.getJson('/api/user')).assertOk()
    app.travel('121 minutes')
    await app.assertGuest()
    ;(await app.getJson('/api/user')).assertUnauthorized()
  })
})

describe('Log.fake()', () => {
  test('keeps the lines; assertLogged, assertNotLogged, assertNothingLogged', async ({ app }) => {
    Log.fake()
    Log.assertNothingLogged()
    ;(await app.getJson('/api/log')).assertOk()
    Log.assertLogged('info', 'Order 42 placed')
    Log.assertLogged('warning', 'Stock')
    Log.assertNotLogged('error', 'Order')
    expect(Log.logged('info').map((line) => line.message)).toEqual(['Order 42 placed'])

    expect(await failure(() => Log.assertLogged('error', 'Payment'))).toBe(
      'Expected a error line containing "Payment", but none was logged.\nLogged lines:\n' +
        '  INFO: Order 42 placed\n  WARNING: Stock is low',
    )
    expect(await failure(() => Log.assertNotLogged('info', 'Order'))).toContain(
      'Expected no info line containing "Order", but one was logged.',
    )
    expect(await failure(() => Log.assertNothingLogged())).toContain(
      'Expected nothing to be logged.',
    )
  })

  test('server errors are logged (and kept)', async ({ app }) => {
    Log.fake()
    ;(await app.getJson('/api/broken')).assertStatus(500)
    Log.assertLogged('error', 'The database fell over')
  })

  test('the checks need Log.fake() first', async ({ app }) => {
    ;(await app.getJson('/api/log')).assertOk()
    expect(() => Log.assertLogged('info', 'Order')).toThrow(
      'Call Log.fake() before Log.assertLogged().',
    )
  })
})
