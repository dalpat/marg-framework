/**
 * Login, sessions, CSRF, API tokens and the `auth` / `guest` route middleware, through the
 * starter's own `--auth=api` scaffold (AuthController, TokenController, the request classes), on
 * every test database: SQLite always, PostgreSQL and MySQL when their URLs are set (db-helpers.ts).
 *
 * The app is a copy of the starter with a few files added: a `notes` table with a policy (step 6's
 * request classes and policies, now with a real login) and a `/whoami` endpoint.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { hash, parseOptions } from '@node-rs/bcrypt'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { pruneTokens } from '../src/cli/database.js'
import { ConfigError } from '../src/core/config.js'
import { type RunningApp, startApp } from '../src/core/index.js'
import { createDatabase, openDatabase } from '../src/db/connect.js'
import { DB } from '../src/db/index.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import type { AnyKysely } from '../src/db/schema.js'
import { settingsFor, testDatabases } from './db-helpers.js'

const starter = resolve(import.meta.dirname, '../../../starter')
const appKey = 'base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI='

/** Files added to the starter copy: a model with a policy, a request class, a controller. */
const extraFiles: Record<string, string> = {
  'database/migrations/2026_12_10_000000_create_notes_table.ts': `import { migration } from 'marg/db'
export default migration({
  up: (schema) =>
    schema.create('notes', (table) => {
      table.id()
      table.foreignId('user_id')
      table.string('title')
      table.timestamps()
    }),
  down: (schema) => schema.drop('notes'),
})
`,
  'src/policies/NotePolicy.ts': `export class NotePolicy {
  update(user, note) {
    return note.userId === user.id
  }
}
`,
  'src/models/Note.ts': `import { Model } from 'marg/orm'
import type { NotePolicy } from '../policies/NotePolicy.js'
export class Note extends Model<'notes', NotePolicy> {}
`,
  'src/http/requests/UpdateNoteRequest.ts': `import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Note } from '../../models/Note.js'
export class UpdateNoteRequest extends FormRequest {
  async authorize() {
    return this.can('update', await Note.findOrFail(Number(this.param('note'))))
  }
  rules() {
    return { title: rule.string().required() }
  }
}
`,
  'src/http/controllers/NoteController.ts': `import { Auth } from 'marg/auth'
import { Note } from '../../models/Note.js'
import { UpdateNoteRequest } from '../requests/UpdateNoteRequest.js'
export class NoteController {
  async update(request: UpdateNoteRequest) {
    const note = await Note.findOrFail(Number(request.param('note')))
    await note.update(request.validated())
    return { title: note.title, by: request.user().email }
  }
  whoami() {
    const user = Auth.user()
    return {
      email: user?.email ?? null,
      id: Auth.id(),
      check: Auth.check(),
      viaRemember: Auth.viaRemember(),
      canRead: user?.tokenCan('posts:read') ?? false,
      canWrite: user?.tokenCan('posts:write') ?? false,
      token: user?.currentAccessToken()?.name ?? null,
    }
  }
}
`,
}

const extraRoutes = `
import { NoteController } from '../src/http/controllers/NoteController.js'
Route.get('/whoami', [NoteController, 'whoami'])
Route.patch('/notes/:note', [NoteController, 'update'])
`

/** A copy of the starter (as `marg new --auth=api` makes it), with the extra files. */
function copyStarter() {
  const folder = join(
    import.meta.dirname,
    `.tmp-auth-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  cpSync(starter, folder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
  })
  for (const [file, text] of Object.entries(extraFiles)) {
    mkdirSync(join(folder, file, '..'), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  const routes = join(folder, 'routes/api.ts')
  writeFileSync(routes, `${readFileSync(routes, 'utf8')}${extraRoutes}`)
  return folder
}

/** A database of its own for one app folder, migrated. */
async function openTestDatabase(appFolder: string, url: string, driver: string) {
  let admin: AnyKysely | undefined
  let name: string | undefined
  if (driver === 'sqlite') {
    url = `sqlite:${join(appFolder, 'database/database.sqlite')}`
  } else {
    name = `marg_login_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    const serverUrl = new URL(url)
    serverUrl.pathname = `/${name}`
    admin = await openDatabase(settingsFor(url), import.meta.dirname)
    url = serverUrl.toString()
  }
  const settings = settingsFor(url)
  await createDatabase(settings, import.meta.dirname)
  const db = await openDatabase(settings, import.meta.dirname)
  await new Migrator(
    db,
    settings,
    findMigrationFiles({ directory: appFolder, extension: '.ts' }),
  ).migrate()
  await db.destroy()
  return {
    url,
    async drop() {
      if (admin !== undefined && name !== undefined) {
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
    },
  }
}

interface Answer {
  readonly status: number
  readonly body: unknown
  readonly headers: Headers
}

/**
 * A client that keeps cookies, like a browser. `site` is its `Sec-Fetch-Site` header (`null`:
 * none, like curl or an old browser).
 */
class Client {
  readonly cookies = new Map<string, string>()

  constructor(
    private readonly baseUrl: string,
    public site: 'same-origin' | 'same-site' | 'cross-site' | null = 'same-origin',
  ) {}

  async send(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const cookie = [...this.cookies]
      .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
      .join('; ')
    const response = await fetch(`${this.baseUrl}/api${path}`, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(this.site === null ? {} : { 'sec-fetch-site': this.site }),
        ...(cookie === '' ? {} : { cookie }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair = ''] = setCookie.split(';')
      const index = pair.indexOf('=')
      const name = pair.slice(0, index)
      const value = decodeURIComponent(pair.slice(index + 1))
      if (/Max-Age=0\b/.test(setCookie)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await response.text()
    return {
      status: response.status,
      body: text === '' ? null : JSON.parse(text),
      headers: response.headers,
    }
  }

  /** The `X-XSRF-TOKEN` header, read from the `XSRF-TOKEN` cookie (what axios does). */
  xsrf(): Record<string, string> {
    return { 'x-xsrf-token': this.cookies.get('XSRF-TOKEN') ?? '' }
  }
}

const password = 'correct horse battery'

for (const database of testDatabases()) {
  describe(`login on ${database.driver}`, () => {
    let appFolder: string
    let opened: Awaited<ReturnType<typeof openTestDatabase>>
    let app: RunningApp

    beforeAll(async () => {
      appFolder = copyStarter()
      opened = await openTestDatabase(appFolder, database.url, database.driver)
      for (const name of ['DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
        vi.stubEnv(name, '')
      }
      vi.stubEnv('DATABASE_URL', opened.url)
      vi.stubEnv('APP_ENV', 'local')
      vi.stubEnv('APP_KEY', appKey)
      vi.stubEnv('BCRYPT_ROUNDS', '4')
      vi.stubEnv('SESSION_DRIVER', 'database')
      vi.stubEnv('CACHE_LIMITER', 'database')
      app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false })
    })

    afterAll(async () => {
      await app?.close()
      vi.unstubAllEnvs()
      await opened?.drop()
      if (appFolder !== undefined) rmSync(appFolder, { recursive: true, force: true })
    })

    beforeEach(async () => {
      for (const table of ['notes', 'personal_access_tokens', 'sessions', 'cache', 'users']) {
        await (DB.kysely() as unknown as AnyKysely).deleteFrom(table).execute()
      }
    })

    async function register(browser = new Client(app.url), email = 'asha@example.com') {
      const answer = await browser.send('POST', '/register', {
        name: 'Asha',
        email,
        password,
        passwordConfirmation: password,
      })
      expect(answer.status).toBe(201)
      return { browser, user: answer.body as { id: number; email: string } }
    }

    function sessionId(browser: Client) {
      return browser.cookies.get('marg_session')?.split('.')[0]
    }

    test('register → logged in (cookie) → /api/user → logout → 401', async () => {
      const browser = new Client(app.url)
      const registered = await browser.send('POST', '/register', {
        name: 'Asha',
        email: 'asha@example.com',
        password,
        passwordConfirmation: password,
      })
      expect(registered.status).toBe(201)
      expect(registered.body).toMatchObject({ name: 'Asha', email: 'asha@example.com' })
      expect(registered.body).not.toHaveProperty('password')
      expect(registered.body).not.toHaveProperty('rememberToken')
      const stored = await DB.kysely()
        .selectFrom('users')
        .select('password')
        .executeTakeFirstOrThrow()
      expect(stored.password).toMatch(/^\$2b\$04\$/) // bcrypt, BCRYPT_ROUNDS=4

      const setCookies = registered.headers.getSetCookie()
      expect(setCookies.find((cookie) => cookie.startsWith('marg_session='))).toMatch(
        /HttpOnly; SameSite=Lax$/,
      )
      expect(setCookies.find((cookie) => cookie.startsWith('XSRF-TOKEN='))).not.toContain(
        'HttpOnly',
      )

      const me = await browser.send('GET', '/user')
      expect(me.status).toBe(200)
      expect(me.body).toMatchObject({ email: 'asha@example.com' })

      const loggedOut = await browser.send('POST', '/logout')
      expect(loggedOut.status).toBe(204)
      const after = await browser.send('GET', '/user')
      expect(after.status).toBe(401)
      expect(after.body).toEqual({ message: 'Unauthenticated.' })
      expect(await DB.kysely().selectFrom('sessions').selectAll().execute()).toEqual([])
    })

    test('login: wrong password → 422 like Laravel; right password → 200 with the user', async () => {
      const { browser } = await register()
      await browser.send('POST', '/logout')

      const wrong = await browser.send('POST', '/login', {
        email: 'asha@example.com',
        password: 'nope',
      })
      expect(wrong.status).toBe(422)
      expect(wrong.body).toEqual({
        message: 'These credentials do not match our records.',
        errors: { email: ['These credentials do not match our records.'] },
      })
      const unknown = await browser.send('POST', '/login', {
        email: 'nobody@example.com',
        password,
      })
      expect(unknown.status).toBe(422)

      const right = await browser.send('POST', '/login', { email: 'asha@example.com', password })
      expect(right.status).toBe(200)
      expect(right.body).toMatchObject({ email: 'asha@example.com' })
      expect((await browser.send('GET', '/whoami')).body).toMatchObject({
        email: 'asha@example.com',
        check: true,
        viaRemember: false,
        canRead: true, // a session can do everything a token could
        token: null,
      })
    })

    test('login gives a new session id (no session fixation); the old id is a guest', async () => {
      await register()
      const browser = new Client(app.url)
      await browser.send('GET', '/hello')
      const before = sessionId(browser)
      expect(before).toHaveLength(40)
      const oldCookies = new Map(browser.cookies)

      await browser.send('POST', '/login', { email: 'asha@example.com', password })
      expect(sessionId(browser)).not.toBe(before)
      expect((await browser.send('GET', '/user')).status).toBe(200)

      const attacker = new Client(app.url)
      for (const [name, value] of oldCookies) attacker.cookies.set(name, value)
      expect((await attacker.send('GET', '/user')).status).toBe(401)
    })

    test('a forged or unsigned session cookie is a guest', async () => {
      const { browser } = await register()
      const id = sessionId(browser) as string
      const forged = new Client(app.url)
      forged.cookies.set('marg_session', `${id}.not-the-signature`)
      expect((await forged.send('GET', '/user')).status).toBe(401)
      forged.cookies.set('marg_session', id)
      expect((await forged.send('GET', '/user')).status).toBe(401)
    })

    test('remember me: a 400-day cookie logs the user in again; logout makes it stop working', async () => {
      const { browser } = await register()
      await browser.send('POST', '/logout')
      const login = await browser.send('POST', '/login', {
        email: 'asha@example.com',
        password,
        remember: true,
      })
      expect(login.status).toBe(200)
      const rememberCookie = login.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith('marg_session_remember='))
      expect(rememberCookie).toContain(`Max-Age=${400 * 24 * 60 * 60}`)
      expect(rememberCookie).toContain('HttpOnly')

      // The browser closed: the session cookie is gone, the remember-me cookie is not.
      browser.cookies.delete('marg_session')
      const whoami = await browser.send('GET', '/whoami')
      expect(whoami.body).toMatchObject({ email: 'asha@example.com', viaRemember: true })
      expect(sessionId(browser)).toHaveLength(40)
      expect((await browser.send('GET', '/whoami')).body).toMatchObject({ viaRemember: false })

      const stolen = new Map(browser.cookies)
      await browser.send('POST', '/logout')
      expect(browser.cookies.has('marg_session_remember')).toBe(false)
      const thief = new Client(app.url)
      thief.cookies.set('marg_session_remember', stolen.get('marg_session_remember') as string)
      expect((await thief.send('GET', '/user')).status).toBe(401)
    })

    test('login hashes the password again when BCRYPT_ROUNDS changed', async () => {
      const { user } = await register()
      await DB.kysely()
        .updateTable('users')
        .set({ password: await hash(password, { cost: 5 }) })
        .where('id', '=', user.id)
        .execute()
      const browser = new Client(app.url)
      expect((await browser.send('POST', '/login', { email: user.email, password })).status).toBe(
        200,
      )
      const stored = await DB.kysely()
        .selectFrom('users')
        .select('password')
        .executeTakeFirstOrThrow()
      expect(parseOptions(stored.password).cost).toBe(4)
    })

    test('CSRF: a cookie request from another site needs the X-XSRF-TOKEN header', async () => {
      const { browser } = await register()

      browser.site = 'cross-site'
      const blocked = await browser.send('POST', '/tokens', { name: 'cli' })
      expect(blocked.status).toBe(403)
      expect(blocked.body).toEqual({ message: 'CSRF token mismatch.' })
      expect(blocked.headers.get('x-csrf-error')).toBe('token-mismatch')
      expect(await DB.kysely().selectFrom('personal_access_tokens').selectAll().execute()).toEqual(
        [],
      )

      const wrongToken = await browser.send(
        'POST',
        '/tokens',
        { name: 'cli' },
        { 'x-xsrf-token': 'x' },
      )
      expect(wrongToken.status).toBe(403)
      const withToken = await browser.send('POST', '/tokens', { name: 'cli' }, browser.xsrf())
      expect(withToken.status).toBe(201)

      // Old browsers and other clients send no Sec-Fetch-Site: the header decides.
      browser.site = null
      expect((await browser.send('POST', '/tokens', { name: 'cli' })).status).toBe(403)
      expect((await browser.send('POST', '/tokens', { name: 'cli' }, browser.xsrf())).status).toBe(
        201,
      )

      // Same origin passes with no header; safe methods are never checked.
      browser.site = 'same-origin'
      expect((await browser.send('POST', '/tokens', { name: 'cli' })).status).toBe(201)
      browser.site = 'cross-site'
      expect((await browser.send('GET', '/user')).status).toBe(200)
    })

    test('CSRF: another site cannot log a browser in; a client with no cookies (curl) can', async () => {
      await register()
      const victim = new Client(app.url, 'cross-site')
      const forged = await victim.send('POST', '/login', { email: 'asha@example.com', password })
      expect(forged.status).toBe(403)
      expect(forged.headers.get('x-csrf-error')).toBe('token-mismatch')

      const curl = new Client(app.url, null)
      expect(
        (await curl.send('POST', '/login', { email: 'asha@example.com', password })).status,
      ).toBe(200)
      // From now on curl has cookies, so unsafe requests need the header, like a browser.
      expect((await curl.send('POST', '/logout')).status).toBe(403)
      expect((await curl.send('POST', '/logout', undefined, curl.xsrf())).status).toBe(204)
    })

    test('API tokens: create, use, abilities, revoke, stored as SHA-256; Bearer skips CSRF', async () => {
      const { browser } = await register()
      const created = await browser.send('POST', '/tokens', {
        name: 'phone',
        abilities: ['posts:read'],
      })
      expect(created.status).toBe(201)
      const { token, id } = created.body as { token: string; id: number }
      expect(token).toMatch(new RegExp(`^${id}\\|[\\w-]{40}$`))
      const row = await DB.kysely()
        .selectFrom('personal_access_tokens')
        .selectAll()
        .executeTakeFirstOrThrow()
      expect(row.token).toHaveLength(64)
      expect(row.token).not.toContain(token.split('|')[1])
      expect(row.tokenable_type).toBe('users')

      // A client with only the token (a cross-site page can't send it, so no CSRF check).
      const phone = new Client(app.url, 'cross-site')
      const bearer = { authorization: `Bearer ${token}` }
      expect((await phone.send('GET', '/user', undefined, bearer)).body).toMatchObject({
        email: 'asha@example.com',
      })
      expect(phone.cookies.size).toBe(0) // no session for token requests
      expect((await phone.send('GET', '/whoami', undefined, bearer)).body).toMatchObject({
        canRead: true,
        canWrite: false,
        token: 'phone',
      })
      const lastUsed = await DB.kysely()
        .selectFrom('personal_access_tokens')
        .select('last_used_at')
        .executeTakeFirstOrThrow()
      expect(lastUsed.last_used_at).not.toBeNull()

      // A token may not make a token with more abilities than itself.
      const escalate = await phone.send('POST', '/tokens', { name: 'all' }, bearer)
      expect(escalate.status).toBe(403)
      const same = await phone.send(
        'POST',
        '/tokens',
        { name: 'r', abilities: ['posts:read'] },
        bearer,
      )
      expect(same.status).toBe(201)

      const list = await browser.send('GET', '/tokens')
      expect(list.body).toHaveLength(2)
      expect((list.body as object[])[0]).not.toHaveProperty('token')

      // Revoke: DELETE /api/tokens/:id, then the token is a guest.
      expect((await browser.send('DELETE', `/tokens/${id}`)).status).toBe(204)
      expect((await browser.send('DELETE', `/tokens/${id}`)).status).toBe(404)
      const revoked = await phone.send('GET', '/user', undefined, bearer)
      expect(revoked.status).toBe(401)
      expect(revoked.body).toEqual({ message: 'Unauthenticated.' })

      // Logout with a token deletes that token.
      const second = (same.body as { token: string }).token
      const secondBearer = { authorization: `Bearer ${second}` }
      expect((await phone.send('POST', '/logout', undefined, secondBearer)).status).toBe(204)
      expect((await phone.send('GET', '/user', undefined, secondBearer)).status).toBe(401)

      // Not a Marg token (a JWT for Passport, say): a guest, with no query.
      expect(
        (await phone.send('GET', '/user', undefined, { authorization: 'Bearer abc.def' })).status,
      ).toBe(401)
    })

    test('expired tokens are rejected; marg auth:prune-tokens deletes old ones', async () => {
      const { user } = await register()
      const kysely = DB.kysely()
      const browser = new Client(app.url)
      await browser.send('POST', '/login', { email: user.email, password })
      for (const name of ['fresh', 'expired', 'long-expired']) {
        await browser.send('POST', '/tokens', { name })
      }
      const tokens = (await browser.send('GET', '/tokens')).body as { id: number; name: string }[]
      const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)
      // Raw Kysely gets no casts: SQLite keeps dates as text.
      const stored = (date: Date) =>
        database.driver === 'sqlite' ? date.toISOString().slice(0, 19).replace('T', ' ') : date
      const byName = (name: string) => tokens.find((token) => token.name === name)?.id as number
      await kysely
        .updateTable('personal_access_tokens')
        .set({ expires_at: stored(hoursAgo(1)) })
        .where('id', '=', byName('expired'))
        .execute()
      await kysely
        .updateTable('personal_access_tokens')
        .set({ expires_at: stored(hoursAgo(48)) })
        .where('id', '=', byName('long-expired'))
        .execute()

      // An expired token is a guest (the plain token is not stored, so make one directly).
      const { User } = (await import(join(appFolder, 'src/models/User.ts'))) as {
        User: {
          find(
            id: number,
          ): Promise<{ createToken(...args: unknown[]): Promise<{ plainTextToken: string }> }>
        }
      }
      const model = await User.find(user.id)
      const soon = await model.createToken('soon', ['*'], {
        expiresAt: new Date(Date.now() + 60_000),
      })
      const gone = await model.createToken('gone', ['*'], { expiresAt: hoursAgo(1) })
      const phone = new Client(app.url, null)
      const asToken = (token: string) => ({ authorization: `Bearer ${token}` })
      expect(
        (await phone.send('GET', '/user', undefined, asToken(soon.plainTextToken))).status,
      ).toBe(200)
      expect(
        (await phone.send('GET', '/user', undefined, asToken(gone.plainTextToken))).status,
      ).toBe(401)

      const output: string[] = []
      expect(await pruneTokens({ appFolder, log: (line) => output.push(line) })).toBe(0)
      expect(output).toEqual(['Deleted 1 API token(s) that expired more than 24 hours ago.'])
      const left = await kysely.selectFrom('personal_access_tokens').select('name').execute()
      expect(left.map((token) => token.name).sort()).toEqual(['expired', 'fresh', 'gone', 'soon'])
    })

    test('the auth middleware: 401 JSON for guests; guest middleware: 403 when logged in', async () => {
      const guest = new Client(app.url)
      for (const [method, path] of [
        ['GET', '/user'],
        ['POST', '/logout'],
        ['GET', '/tokens'],
      ] as const) {
        const answer = await guest.send(method, path)
        expect(answer.status, `${method} ${path}`).toBe(401)
        expect(answer.body).toEqual({ message: 'Unauthenticated.' })
      }

      const { browser } = await register()
      const again = await browser.send('POST', '/login', { email: 'asha@example.com', password })
      expect(again.status).toBe(403)
      expect(again.body).toEqual({ message: 'Already authenticated.' })
      expect((await browser.send('POST', '/register', {})).status).toBe(403)
    })

    test('login is rate limited: 5 tries a minute per email + IP, then 429; a good login resets it', async () => {
      await register()
      const browser = new Client(app.url)
      const tryLogin = (pass: string, email = 'asha@example.com') =>
        browser.send('POST', '/login', { email, password: pass })

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        expect((await tryLogin('wrong')).status).toBe(422)
      }
      expect((await tryLogin(password)).status).toBe(200) // clears the count
      await browser.send('POST', '/logout')

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        expect((await tryLogin('wrong')).status, `attempt ${attempt}`).toBe(422)
      }
      const blocked = await tryLogin(password)
      expect(blocked.status).toBe(429)
      expect(blocked.body).toEqual({
        message: expect.stringMatching(
          /^Too many login attempts\. Please try again in \d+ seconds\.$/,
        ),
      })
      const retryAfter = Number(blocked.headers.get('retry-after'))
      expect(retryAfter).toBeGreaterThan(50)
      expect(retryAfter).toBeLessThanOrEqual(60)
      // Per email: another email is not blocked.
      expect((await tryLogin('wrong', 'ravi@example.com')).status).toBe(422)
    })

    test('step 6 with a real login: this.user() and policies in request classes', async () => {
      const { browser: asha, user } = await register()
      const { browser: ravi } = await register(new Client(app.url), 'ravi@example.com')
      const kysely = DB.kysely() as unknown as AnyKysely
      await kysely.insertInto('notes').values({ user_id: user.id, title: 'Mine' }).execute()
      const { id: noteId } = (await kysely
        .selectFrom('notes')
        .select('id')
        .executeTakeFirstOrThrow()) as { id: number }

      const own = await asha.send('PATCH', `/notes/${noteId}`, { title: 'Changed' })
      expect(own.status).toBe(200)
      expect(own.body).toEqual({ title: 'Changed', by: 'asha@example.com' })
      const other = await ravi.send('PATCH', `/notes/${noteId}`, { title: 'Mine now' })
      expect(other.status).toBe(403)
      const guest = await new Client(app.url).send('PATCH', `/notes/${noteId}`, { title: 'x' })
      expect(guest.status).toBe(403)
    })
  })
}

describe('sessions in memory, and start-up checks', () => {
  let appFolder: string

  beforeEach(() => {
    appFolder = copyStarter()
    for (const name of ['DB_CONNECTION', 'DATABASE_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
      vi.stubEnv(name, '')
    }
    vi.stubEnv('APP_ENV', 'local')
    vi.stubEnv('BCRYPT_ROUNDS', '4')
  })

  test('without APP_KEY the app does not start, and says how to fix it', async () => {
    vi.stubEnv('APP_KEY', '')
    try {
      const starting = startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false })
      await expect(starting).rejects.toThrow(ConfigError)
      await expect(starting).rejects.toThrow(
        'APP_KEY is not set. Sessions sign their cookies with it. Run: marg key:generate',
      )
      vi.stubEnv('APP_KEY', 'too-short')
      await expect(
        startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false }),
      ).rejects.toThrow('APP_KEY is too short: it needs 32 bytes. Run: marg key:generate')
    } finally {
      vi.unstubAllEnvs()
      rmSync(appFolder, { recursive: true, force: true })
    }
  })

  test('SESSION_DRIVER=memory and CACHE_LIMITER=memory work with no sessions table', async () => {
    const opened = await openTestDatabase(appFolder, 'sqlite::memory:', 'sqlite')
    vi.stubEnv('DATABASE_URL', opened.url)
    vi.stubEnv('APP_KEY', appKey)
    vi.stubEnv('SESSION_DRIVER', 'memory')
    vi.stubEnv('CACHE_LIMITER', 'memory')
    const app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false })
    try {
      const kysely = DB.kysely() as unknown as AnyKysely
      await kysely.schema.dropTable('sessions').execute()
      await kysely.schema.dropTable('cache').execute()
      const browser = new Client(app.url)
      const registered = await browser.send('POST', '/register', {
        name: 'Asha',
        email: 'asha@example.com',
        password,
        passwordConfirmation: password,
      })
      expect(registered.status).toBe(201)
      expect((await browser.send('GET', '/user')).status).toBe(200)
      await browser.send('POST', '/logout')
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await browser.send('POST', '/login', { email: 'asha@example.com', password: 'wrong' })
      }
      expect(
        (await browser.send('POST', '/login', { email: 'asha@example.com', password })).status,
      ).toBe(429)
    } finally {
      await app.close()
      vi.unstubAllEnvs()
      await opened.drop()
      rmSync(appFolder, { recursive: true, force: true })
    }
  })
})
