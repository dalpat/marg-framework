/**
 * Login, sessions, CSRF, API tokens and the `auth` / `guest` route middleware, through the
 * starter's own `--auth=api` scaffold (AuthController, TokenController, the request classes), on
 * every test database: SQLite always, PostgreSQL and MySQL when their URLs are set (db-helpers.ts).
 *
 * The app is a copy of the starter with a few files added: a `notes` table with a policy (step 6's
 * request classes and policies, now with a real login) and a `/whoami` endpoint.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join, resolve } from 'node:path'
import { hash, parseOptions } from '@node-rs/bcrypt'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { csrfMismatchMessage } from '../src/auth/request-auth.js'
import { pruneTokens } from '../src/cli/database.js'
import { ConfigError } from '../src/core/config.js'
import { type RunningApp, startApp } from '../src/core/index.js'
import { createDatabase, openDatabase } from '../src/db/connect.js'
import { DB } from '../src/db/index.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import type { AnyKysely } from '../src/db/schema.js'
import { LogManager } from '../src/log/index.js'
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
  'src/http/requests/ClientRequest.ts': `import { FormRequest } from 'marg/http'
export class ClientRequest extends FormRequest {
  authorize() {
    return true
  }
  rules() {
    return {}
  }
}
`,
  'src/http/controllers/ClientController.ts': `import { User } from '../../models/User.js'
import type { ClientRequest } from '../requests/ClientRequest.js'
export class ClientController {
  async show(request: ClientRequest) {
    return { ip: request.ip(), path: (await User.paginate(1)).toJSON().path }
  }
}
`,
  // A write with a side effect (a note), to see whether the controller ran.
  'src/http/controllers/WriteController.ts': `import { Note } from '../../models/Note.js'
async function write() {
  await Note.create({ userId: 0, title: 'written' })
  return { written: true }
}
export class WriteController {
  guest() {
    return write()
  }
  counted() {
    return write()
  }
  web() {
    return write()
  }
}
`,
  // Webhooks: a route-file one and a Nest one, in csrf.except; one that is not in the list.
  'src/http/controllers/HookController.ts': `import { Param } from '@nestjs/common'
export class HookController {
  stripe() {
    return { hook: 'stripe' }
  }
  unlisted() {
    return { hook: 'unlisted' }
  }
  file(@Param('name') name: string) {
    return { file: name }
  }
  apiHook() {
    return { hook: 'api' }
  }
}
`,
  'src/http/controllers/NestHookController.ts': `import { Controller, Post } from '@nestjs/common'
@Controller('stripe')
export class NestHookController {
  @Post('events')
  events() {
    return { hook: 'nest' }
  }
}
`,
  'bootstrap/app.ts': `import { createApp } from 'marg/core'
export default createApp({
  csrf: { except: ['webhooks/*', 'stripe/*', 'files/public*', '/api/hooks/*'] },
})
`,
  'public/build/index.html': '<!doctype html><title>Page</title><div id="app"></div>\n',
  // Nest's own decorators, outside the route files: the same CSRF check applies.
  'src/http/controllers/NestWriteController.ts': `import { Controller, Post } from '@nestjs/common'
import { Note } from '../../models/Note.js'
@Controller('nest-notes')
export class NestWriteController {
  @Post()
  async store() {
    await Note.create({ userId: 0, title: 'nest' })
    return { written: true }
  }
}
`,
}

const extraRoutes = `
import { Throttle } from 'marg/http'
import { ClientController } from '../src/http/controllers/ClientController.js'
import { NoteController } from '../src/http/controllers/NoteController.js'
import { WriteController } from '../src/http/controllers/WriteController.js'
import { HookController } from '../src/http/controllers/HookController.js'
Route.get('/client', [ClientController, 'show'])
Route.get('/whoami', [NoteController, 'whoami'])
Route.patch('/notes/:note', [NoteController, 'update'])
Route.post('/guest-notes', [WriteController, 'guest']).middleware('guest')
Route.post('/counted-notes', [WriteController, 'counted']).middleware(Throttle.perMinute(3))
Route.post('/hooks/ping', [HookController, 'apiHook'])
`

/** routes/web.ts: always stateful (session cookie + CSRF), whoever sends the request. */
const webRoutes = `import { Route } from 'marg/http'
import { AuthController } from '../src/http/controllers/AuthController.js'
import { NoteController } from '../src/http/controllers/NoteController.js'
import { WriteController } from '../src/http/controllers/WriteController.js'
import { HookController } from '../src/http/controllers/HookController.js'
Route.get('/web/whoami', [NoteController, 'whoami'])
Route.post('/web/login', [AuthController, 'login']).middleware('guest')
Route.post('/web/notes', [WriteController, 'web'])
Route.post('/webhooks/stripe', [HookController, 'stripe'])
Route.post('/hooks-unlisted/stripe', [HookController, 'unlisted'])
Route.post('/files/:name', [HookController, 'file'])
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
  writeFileSync(join(folder, 'routes/web.ts'), webRoutes)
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
 * A client that keeps cookies, like a browser (or Insomnia with its cookie jar). `site` is its
 * `Sec-Fetch-Site` header (`null`: none, like curl, Insomnia or an old browser); `origin` and
 * `referer` its `Origin` and `Referer` headers (`null`: none). Paths are under `/api`, except
 * `/web/...` (routes/web.ts) and `/nest-notes` (a Nest `@Controller()`).
 */
class Client {
  readonly cookies = new Map<string, string>()
  origin: string | null = null
  referer: string | null = null

  constructor(
    private readonly baseUrl: string,
    public site: 'same-origin' | 'same-site' | 'cross-site' | 'none' | null = 'same-origin',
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
    const prefix =
      /^\/(web|nest-notes|webhooks|WEBHOOKS|hooks-unlisted|stripe|files|dashboard)\b|^\/$/.test(
        path,
      )
        ? ''
        : '/api'
    const response = await fetch(`${this.baseUrl}${prefix}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(this.site === null ? {} : { 'sec-fetch-site': this.site }),
        ...(this.origin === null ? {} : { origin: this.origin }),
        ...(this.referer === null ? {} : { referer: this.referer }),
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
      body: text === '' ? null : text.startsWith('<') ? text : JSON.parse(text),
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
      vi.stubEnv('APP_URL', 'https://marg.example.test')
      vi.stubEnv('STATEFUL_DOMAINS', 'spa.example.test, http://localhost:5173')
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

    test('CSRF: a stateful cookie request needs Sec-Fetch-Site same-origin or X-XSRF-TOKEN', async () => {
      const { browser } = await register()
      // The app's own page, in a browser without Sec-Fetch-Site (old Safari): Origin decides.
      browser.site = null
      browser.origin = app.url

      const blocked = await browser.send('POST', '/tokens', { name: 'cli' })
      expect(blocked.status).toBe(403)
      expect(blocked.body).toEqual({ message: csrfMismatchMessage })
      expect(csrfMismatchMessage).toMatch(/^CSRF token mismatch\. Send the XSRF-TOKEN cookie/)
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
      expect((await browser.send('POST', '/tokens', { name: 'cli' }, browser.xsrf())).status).toBe(
        201,
      )
      // A subdomain in STATEFUL_DOMAINS is same-site, not same-origin: it needs the header too.
      browser.origin = 'https://spa.example.test'
      browser.site = 'same-site'
      expect((await browser.send('POST', '/tokens', { name: 'cli' })).status).toBe(403)
      expect((await browser.send('POST', '/tokens', { name: 'cli' }, browser.xsrf())).status).toBe(
        201,
      )
      // Same origin passes with no header; safe methods are never checked.
      browser.origin = null
      browser.site = 'same-origin'
      expect((await browser.send('POST', '/tokens', { name: 'cli' })).status).toBe(201)
      browser.origin = app.url
      browser.site = null
      expect((await browser.send('GET', '/user')).status).toBe(200)
    })

    test('stateful /api is for the own frontend only: another site gets no cookie login', async () => {
      const { browser } = await register()
      // A forged request from another site, with the victim's cookies: they are ignored.
      const forged = new Client(app.url, 'cross-site')
      for (const [name, value] of browser.cookies) forged.cookies.set(name, value)
      forged.origin = 'https://evil.example'
      const created = await forged.send('POST', '/tokens', { name: 'stolen' }, browser.xsrf())
      expect(created.status).toBe(401)
      expect(created.body).toEqual({ message: 'Unauthenticated.' })
      expect(created.headers.getSetCookie()).toEqual([])
      // CORS lets every site call /api (config/cors.ts), but never with cookies.
      expect(created.headers.get('access-control-allow-origin')).toBe('*')
      expect(created.headers.get('access-control-allow-credentials')).toBeNull()
      expect((await forged.send('GET', '/user')).status).toBe(401)
      expect(await DB.kysely().selectFrom('personal_access_tokens').selectAll().execute()).toEqual(
        [],
      )
      // Origin wins over Sec-Fetch-Site; `Origin: null` (a sandboxed page) is another site too.
      forged.site = 'same-origin'
      expect((await forged.send('GET', '/user')).status).toBe(401)
      forged.origin = 'null'
      expect((await forged.send('GET', '/user')).status).toBe(401)
      // A Referer from another site (no Origin on a GET) is stateless too.
      forged.origin = null
      forged.site = null
      forged.referer = 'https://evil.example/page'
      expect((await forged.send('GET', '/user')).status).toBe(401)

      // Another site cannot log a browser in: no session is made.
      const victim = new Client(app.url, 'cross-site')
      victim.origin = 'https://evil.example'
      const login = await victim.send('POST', '/login', { email: 'asha@example.com', password })
      expect(login.headers.getSetCookie()).toEqual([])
      expect(victim.cookies.size).toBe(0)
      expect(await DB.kysely().selectFrom('sessions').selectAll().execute()).toHaveLength(1)

      // The own sites: the request's own host, APP_URL, STATEFUL_DOMAINS, a Referer from them,
      // and the browser's address bar (Sec-Fetch-Site: none).
      const own = new Client(app.url, null)
      for (const [name, value] of browser.cookies) own.cookies.set(name, value)
      for (const origin of [
        app.url,
        'https://marg.example.test',
        'https://spa.example.test',
        'http://localhost:5173',
      ]) {
        own.origin = origin
        expect((await own.send('GET', '/user')).status, origin).toBe(200)
      }
      own.origin = 'http://localhost:5174'
      expect((await own.send('GET', '/user')).status).toBe(401)
      own.origin = null
      own.referer = `${app.url}/dashboard`
      expect((await own.send('GET', '/user')).status).toBe(200)
      own.referer = null
      own.site = 'none'
      expect((await own.send('GET', '/user')).status).toBe(200)
    })

    test('stateless /api (Insomnia, curl): login and register give a token; cookies ignored, none sent, no CSRF', async () => {
      // No Origin, Referer or Sec-Fetch-Site, but a cookie jar: like Insomnia.
      const insomnia = new Client(app.url, null)
      const registered = await insomnia.send('POST', '/register', {
        name: 'Asha',
        email: 'asha@example.com',
        password,
        passwordConfirmation: password,
      })
      expect(registered.status).toBe(201)
      expect(registered.body).toMatchObject({
        user: { email: 'asha@example.com' },
        token: expect.stringMatching(/^\d+\|/),
      })
      expect(registered.headers.getSetCookie()).toEqual([])
      expect(await DB.kysely().selectFrom('sessions').selectAll().execute()).toEqual([])
      expect((await insomnia.send('GET', '/user')).status).toBe(401) // no Bearer, no cookie login

      // A browser's session cookie, sent by the tool, is ignored: no login, and no CSRF error.
      const { browser } = await register(new Client(app.url), 'ravi@example.com')
      for (const [name, value] of browser.cookies) insomnia.cookies.set(name, value)
      const withCookie = await insomnia.send('POST', '/logout')
      expect(withCookie.status).toBe(401)
      expect(withCookie.headers.getSetCookie()).toEqual([])
      expect((await browser.send('GET', '/user')).status).toBe(200) // still logged in
      expect(
        (await browser.send('POST', '/login', { email: 'ravi@example.com', password })).status,
      ).toBe(403) // guest only

      // Wrong password: 422, like the browser login.
      const wrong = await insomnia.send('POST', '/login', {
        email: 'asha@example.com',
        password: 'nope',
      })
      expect(wrong.status).toBe(422)
      expect(wrong.body).toEqual({
        message: 'These credentials do not match our records.',
        errors: { email: ['These credentials do not match our records.'] },
      })

      // POST /api/login gives a token; no session and no cookie.
      const login = await insomnia.send('POST', '/login', {
        email: 'asha@example.com',
        password,
        deviceName: 'insomnia',
      })
      expect(login.status).toBe(200)
      expect(login.headers.getSetCookie()).toEqual([])
      const { token } = login.body as { token: string }
      const bearer = { authorization: `Bearer ${token}` }
      const me = await insomnia.send('GET', '/user', undefined, bearer)
      expect(me.status).toBe(200)
      expect(me.body).toMatchObject({ email: 'asha@example.com' })
      expect((await insomnia.send('GET', '/whoami', undefined, bearer)).body).toMatchObject({
        canRead: true,
        canWrite: true,
        token: 'insomnia',
      })
      // The guest middleware still works: a token user is logged in.
      expect((await insomnia.send('POST', '/register', {}, bearer)).status).toBe(403)

      // POST /api/logout with a token deletes that token.
      expect((await insomnia.send('POST', '/logout', undefined, bearer)).status).toBe(204)
      expect((await insomnia.send('GET', '/user', undefined, bearer)).status).toBe(401)
    })

    test('the token is named after the client when no deviceName is sent', async () => {
      await register()
      const tool = new Client(app.url, null)
      const login = await tool.send(
        'POST',
        '/login',
        { email: 'asha@example.com', password },
        { 'user-agent': 'insomnia/12.1.0' },
      )
      const bearer = { authorization: `Bearer ${(login.body as { token: string }).token}` }
      expect((await tool.send('GET', '/whoami', undefined, bearer)).body).toMatchObject({
        token: 'insomnia',
      })
    })

    test('API logins share the login rate limit: 5 tries a minute per email + IP', async () => {
      await register()
      const tool = new Client(app.url, null)
      const tryLogin = (pass: string) =>
        tool.send('POST', '/login', { email: 'asha@example.com', password: pass })
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        expect((await tryLogin('wrong')).status, `attempt ${attempt}`).toBe(422)
      }
      const blocked = await tryLogin(password)
      expect(blocked.status).toBe(429)
      expect(blocked.body).toEqual({
        message: expect.stringMatching(/^Too many login attempts\./),
      })
    })

    test('routes/web.ts is always stateful: cookies and CSRF, even from a tool with no Origin', async () => {
      await register()
      const curl = new Client(app.url, null)
      // Like Laravel's web routes: every write needs CSRF proof, with or without a cookie.
      const refused = await curl.send('POST', '/web/login', { email: 'asha@example.com', password })
      expect(refused.status).toBe(403)
      expect(refused.body).toEqual({ message: csrfMismatchMessage })
      const login = await curl.send(
        'POST',
        '/web/login',
        { email: 'asha@example.com', password },
        curl.xsrf(),
      )
      expect(login.status).toBe(200)
      expect(curl.cookies.has('marg_session')).toBe(true)
      expect((await curl.send('GET', '/web/whoami')).body).toMatchObject({
        email: 'asha@example.com',
      })
      // With the cookie, a write needs CSRF proof.
      const again = await curl.send('POST', '/web/login', { email: 'asha@example.com', password })
      expect(again.status).toBe(403)
      expect(again.body).toEqual({ message: csrfMismatchMessage })
      // Another site cannot log a browser in on a web route either.
      const victim = new Client(app.url, 'cross-site')
      victim.origin = 'https://evil.example'
      const forged = await victim.send('POST', '/web/login', {
        email: 'asha@example.com',
        password,
      })
      expect(forged.status).toBe(403)
    })

    test('#6 login CSRF: another site cannot log a browser in on routes/web.ts, even without Sec-Fetch-Site', async () => {
      await register()
      // Old Safari, or a site on plain HTTP: no Sec-Fetch-Site, but a POST always has an Origin.
      for (const origin of ['https://evil.example', 'null']) {
        const victim = new Client(app.url, null)
        victim.origin = origin
        const forged = await victim.send('POST', '/web/login', {
          email: 'asha@example.com',
          password,
        })
        expect(forged.status, origin).toBe(403)
        expect(forged.body).toEqual({ message: csrfMismatchMessage })
        victim.origin = null
        expect((await victim.send('GET', '/web/whoami')).body).toMatchObject({ email: null })
      }
      // A Referer from another site, with no Origin, is another site too.
      const referred = new Client(app.url, null)
      referred.referer = 'https://evil.example/form'
      expect(
        (await referred.send('POST', '/web/login', { email: 'asha@example.com', password })).status,
      ).toBe(403)
      // The app's own page in such a browser needs the token too (it has no Sec-Fetch-Site).
      const own = new Client(app.url, null)
      own.origin = app.url
      const body = { email: 'asha@example.com', password }
      expect((await own.send('POST', '/web/login', body)).status).toBe(403)
      expect((await own.send('POST', '/web/login', body, own.xsrf())).status).toBe(200)
    })

    const notes = () =>
      (DB.kysely() as unknown as AnyKysely).selectFrom('notes').selectAll().execute()
    const users = () => DB.kysely().selectFrom('users').selectAll().execute()
    const sessions = () => DB.kysely().selectFrom('sessions').selectAll().execute()
    const clear = (table: string) =>
      (DB.kysely() as unknown as AnyKysely).deleteFrom(table).execute()

    /** A page on another host in STATEFUL_DOMAINS (Vite on localhost:5173), with no cookie yet. */
    function spaPage(site: 'same-site' | null = 'same-site') {
      const spa = new Client(app.url, site)
      spa.origin = 'http://localhost:5173'
      return spa
    }

    /** Expects Marg's CSRF answer: 403 `{ message: "CSRF token mismatch. …" }`. */
    function expectMismatch(answer: Answer, label?: string) {
      expect(answer.status, label).toBe(403)
      expect(answer.body, label).toEqual({ message: csrfMismatchMessage })
      expect(answer.headers.get('x-csrf-error'), label).toBe('token-mismatch')
    }

    test('CSRF before the controller: register from a stateful host without the token makes no user', async () => {
      // A browser (same-site), and curl with only an Origin (like an old browser).
      for (const site of ['same-site', null] as const) {
        const spa = spaPage(site)
        const body = {
          name: 'Asha',
          email: 'asha@example.com',
          password,
          passwordConfirmation: password,
        }
        expectMismatch(await spa.send('POST', '/register', body), String(site))
        expect(await users(), String(site)).toEqual([])
        expect(await sessions(), String(site)).toEqual([])
        // The 403 sets the XSRF-TOKEN cookie, so the frontend can send it and try again.
        const again = await spa.send('POST', '/register', body, spa.xsrf())
        expect(again.status, String(site)).toBe(201)
        await clear('sessions')
        await clear('users')
      }
    })

    test('CSRF before the controller: login from a stateful host without the token starts no session and counts no try', async () => {
      await register(new Client(app.url, null)) // an API tool: no session
      // Each try is a fresh page with no cookie yet (a page with the cookie was refused before).
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const spa = spaPage(attempt % 2 === 0 ? null : 'same-site')
        expectMismatch(
          await spa.send('POST', '/login', { email: 'asha@example.com', password }),
          `attempt ${attempt}`,
        )
        expect((await spa.send('GET', '/user')).status, `attempt ${attempt}`).toBe(401)
      }
      expect(await sessions()).toEqual([])
      // The login limit (5 a minute) did not count the refused tries.
      const spa = spaPage()
      await spa.send('GET', '/user') // sets the XSRF-TOKEN cookie
      const login = await spa.send(
        'POST',
        '/login',
        { email: 'asha@example.com', password },
        spa.xsrf(),
      )
      expect(login.status).toBe(200)
      expect(await sessions()).toHaveLength(1)
    })

    test('CSRF before the controller: a guest-only POST with a side effect, from a stateful host', async () => {
      expectMismatch(await spaPage().send('POST', '/guest-notes'))
      expectMismatch(await spaPage(null).send('POST', '/guest-notes'))
      expect(await notes()).toEqual([])
    })

    test('CSRF before the controller: routes/web.ts and Nest @Post() controllers, even from a tool with no Origin', async () => {
      for (const path of ['/web/notes', '/nest-notes']) {
        expectMismatch(await new Client(app.url, null).send('POST', path), path)
        const victim = new Client(app.url, 'cross-site')
        victim.origin = 'https://evil.example'
        expectMismatch(await victim.send('POST', path), path)
        expect(await notes(), path).toEqual([])
        // The app's own page passes.
        expect((await new Client(app.url).send('POST', path)).status, path).toBe(201)
        await clear('notes')
      }
    })

    test('CSRF before route middleware: a refused request is not counted by a throttle', async () => {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const refused = await spaPage().send('POST', '/counted-notes')
        expectMismatch(refused, `attempt ${attempt}`)
        expect(refused.headers.get('x-ratelimit-remaining')).toBeNull()
      }
      expect(await notes()).toEqual([])
      const own = await new Client(app.url).send('POST', '/counted-notes')
      expect(own.status).toBe(201)
      expect(own.headers.get('x-ratelimit-remaining')).toBe('2')
    })

    test('CSRF: what keeps working with no token', async () => {
      // Insomnia: no Origin, Referer or Sec-Fetch-Site; with and without a Bearer token.
      const insomnia = new Client(app.url, null)
      expect((await insomnia.send('POST', '/guest-notes')).status).toBe(201)
      expect(
        (await insomnia.send('POST', '/guest-notes', undefined, { authorization: 'Bearer 1|nope' }))
          .status,
      ).toBe(201)
      // Another site, not in STATEFUL_DOMAINS: stateless.
      const other = new Client(app.url, 'cross-site')
      other.origin = 'https://evil.example'
      expect((await other.send('POST', '/guest-notes')).status).toBe(201)
      // The same site, by Sec-Fetch-Site, with no cookie and no token.
      const own = new Client(app.url)
      own.origin = app.url
      expect((await own.send('POST', '/guest-notes')).status).toBe(201)
      // A stateful host with the right X-XSRF-TOKEN.
      const spa = spaPage()
      expect((await spa.send('GET', '/user')).status).toBe(401) // sets the XSRF-TOKEN cookie
      expect((await spa.send('POST', '/guest-notes', undefined, spa.xsrf())).status).toBe(201)
      expect(await notes()).toHaveLength(5)
      // GET, HEAD and OPTIONS are never checked.
      for (const method of ['GET', 'HEAD']) {
        expect((await spaPage().send(method, '/user')).status, method).toBe(401)
        expect((await spaPage().send(method, '/web/whoami')).status, method).toBe(200)
      }
      const preflight = await fetch(`${app.url}/api/guest-notes`, {
        method: 'OPTIONS',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-xsrf-token',
        },
      })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
    })

    /** A request sent exactly as written (fetch would clean up `..` and `%2F`), with no headers. */
    function rawPost(path: string): Promise<{ status: number; body: unknown }> {
      const url = new URL(app.url)
      return new Promise((done, fail) => {
        const sent = httpRequest(
          {
            host: url.hostname,
            port: url.port,
            method: 'POST',
            path,
            headers: { accept: 'application/json' },
          },
          (answer) => {
            let text = ''
            answer.on('data', (chunk) => {
              text += chunk
            })
            answer.on('end', () =>
              done({ status: answer.statusCode ?? 0, body: JSON.parse(text || 'null') }),
            )
          },
        )
        sent.on('error', fail)
        sent.end()
      })
    }

    test('csrf.except: webhooks in routes/web.ts, a Nest @Controller() and stateful /api skip CSRF', async () => {
      const server = new Client(app.url, null) // Stripe: no Origin, Referer, Sec-Fetch-Site or cookies
      expect((await server.send('POST', '/webhooks/stripe')).body).toEqual({ hook: 'stripe' })
      expect((await server.send('POST', '/webhooks/stripe/')).status).toBe(201)
      expect((await server.send('POST', '/webhooks/stripe?event=1')).status).toBe(201)
      expect((await server.send('POST', '/WEBHOOKS/stripe')).status).toBe(201) // the same route
      expect((await server.send('POST', '/stripe/events')).body).toEqual({ hook: 'nest' })
      // From the app's own frontend, /api is stateful: the list counts there too.
      expect((await spaPage().send('POST', '/hooks/ping')).body).toEqual({ hook: 'api' })
      // Not in the list: CSRF as before.
      expectMismatch(await server.send('POST', '/hooks-unlisted/stripe'))
      expectMismatch(await spaPage().send('POST', '/guest-notes'))
      // `files/public*` is in the list, but an encoded `/` or `..` never matches it.
      expect((await rawPost('/files/public-report')).status).toBe(201)
      for (const path of [
        '/files/public%2F..%2Fsecret',
        '/files/public/../files/secret',
        '/files/x?/files/public',
      ]) {
        expect((await rawPost(path)).status, path).not.toBe(201)
      }
      expect(await rawPost('/files/public%2F..%2Fsecret')).toEqual({
        status: 403,
        body: { message: csrfMismatchMessage },
      })
    })

    test('a refused call from a server logs a hint once per route; the answer stays the same', async () => {
      const warnings: string[] = []
      const write = vi.spyOn(LogManager.prototype, 'write').mockImplementation((level, message) => {
        if (level === 'warning') warnings.push(message)
      })
      try {
        const server = new Client(app.url, null)
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          const refused = await server.send('POST', '/hooks-unlisted/stripe')
          expect(refused.status).toBe(403)
          expect(refused.body).toEqual({ message: csrfMismatchMessage })
        }
        // A browser (it sends Origin) gets no hint: that is a real CSRF refusal.
        expectMismatch(await spaPage().send('POST', '/web/notes'))
        expect(warnings).toEqual([
          'POST /hooks-unlisted/stripe got 403 "CSRF token mismatch": the request had no Origin, ' +
            'Referer, Sec-Fetch-Site or cookies, so it looks like a call from a server (a webhook). ' +
            'Calls from servers belong in routes/api.ts, or add the path to csrf.except in ' +
            "bootstrap/app.ts: createApp({ csrf: { except: ['hooks-unlisted/stripe'] } }).",
        ])
      } finally {
        write.mockRestore()
      }
    })

    test('a Bearer header never changes CSRF: stateful requests are checked, Bearer or not', async () => {
      const { browser } = await register(new Client(app.url), 'ravi@example.com')
      await clear('sessions')
      await register(new Client(app.url, null)) // asha, an API tool: no session
      const junk = { authorization: 'Bearer x' }
      // A cross-site browser, junk Bearer, a web.ts POST: refused, nothing written.
      const evil = new Client(app.url, 'cross-site')
      evil.origin = 'https://evil.example'
      expectMismatch(await evil.send('POST', '/web/notes', undefined, junk))
      expect(await notes()).toEqual([])
      // Cross-site /web/login with a Bearer header: refused, no cookie, no session.
      const login = await evil.send(
        'POST',
        '/web/login',
        { email: 'asha@example.com', password },
        junk,
      )
      expectMismatch(login)
      // Not logged in: nothing stored, and the 403's guest cookie (for a retry) logs no one in.
      expect(await sessions()).toEqual([])
      const same = new Client(app.url)
      for (const [name, value] of evil.cookies) same.cookies.set(name, value)
      expect((await same.send('GET', '/web/whoami')).body).toMatchObject({ email: null })
      // A STATEFUL_DOMAINS page on /api with a Bearer header (junk or real) and no CSRF token.
      const { token } = (
        await new Client(app.url, null).send('POST', '/login', {
          email: 'asha@example.com',
          password,
        })
      ).body as { token: string }
      for (const authorization of ['Bearer x', `Bearer ${token}`]) {
        expectMismatch(await spaPage().send('POST', '/guest-notes', undefined, { authorization }))
        expectMismatch(await spaPage().send('POST', '/tokens', { name: 'x' }, { authorization }))
      }
      expect(await notes()).toEqual([])
      // The same-site browser with its session and a Bearer header: CSRF passes, it works.
      expect((await browser.send('POST', '/web/notes', undefined, junk)).status).toBe(201)
    })

    test('a same-site login with an old Bearer header gets a normal cookie session', async () => {
      await register(new Client(app.url, null))
      const page = new Client(app.url) // Sec-Fetch-Site: same-origin
      const login = await page.send(
        'POST',
        '/login',
        { email: 'asha@example.com', password },
        { authorization: 'Bearer 1|old-token' },
      )
      expect(login.status).toBe(200)
      expect(login.body).toMatchObject({ email: 'asha@example.com' })
      expect(login.body).not.toHaveProperty('token')
      expect(page.cookies.has('marg_session')).toBe(true)
      expect(await sessions()).toHaveLength(1)
      expect((await page.send('GET', '/user')).body).toMatchObject({ email: 'asha@example.com' })
      // Logout ends that session, even with the old header.
      const out = await page.send('POST', '/logout', undefined, {
        authorization: 'Bearer 1|old-token',
      })
      expect(out.status).toBe(204)
      expect((await page.send('GET', '/user')).status).toBe(401)
    })

    test('Bearer clients that are not stateful keep working with no CSRF', async () => {
      await register(new Client(app.url, null))
      const tool = new Client(app.url, null) // Insomnia, a mobile app
      const { token } = (await tool.send('POST', '/login', { email: 'asha@example.com', password }))
        .body as { token: string }
      const bearer = { authorization: `Bearer ${token}` }
      expect((await tool.send('POST', '/tokens', { name: 'cli' }, bearer)).status).toBe(201)
      const other = new Client(app.url, 'cross-site')
      other.origin = 'https://other.example'
      expect((await other.send('POST', '/tokens', { name: 'other' }, bearer)).status).toBe(201)
      expect(other.cookies.size).toBe(0)
      expect(
        (await tool.send('POST', '/guest-notes', undefined, { authorization: 'Bearer x' })).status,
      ).toBe(201)
      // Same origin with the CSRF token and a Bearer header: fine.
      const page = new Client(app.url, null)
      page.origin = app.url
      await page.send('GET', '/user')
      expect(
        (await page.send('POST', '/tokens', { name: 'page' }, { ...bearer, ...page.xsrf() }))
          .status,
      ).toBe(201)
    })

    test('the page sets the XSRF-TOKEN cookie, so its first POST works without Sec-Fetch-Site', async () => {
      await register(new Client(app.url, null))
      // Plain HTTP on a host that is not localhost, or Safari before 16.4: Origin, no Sec-Fetch-Site.
      const old = new Client(app.url, null)
      old.origin = app.url
      const page = await old.send('GET', '/', undefined, { accept: 'text/html' })
      expect(page.status).toBe(200)
      expect(page.body).toContain('<title>Page</title>')
      expect(old.cookies.has('XSRF-TOKEN')).toBe(true)
      expect(await sessions()).toEqual([]) // nothing stored for a guest
      // What the starter's api() sends: the cookies, and the XSRF-TOKEN cookie as X-XSRF-TOKEN.
      const login = await old.send(
        'POST',
        '/login',
        { email: 'asha@example.com', password },
        old.xsrf(),
      )
      expect(login.status).toBe(200)
      expect(await sessions()).toHaveLength(1)
      // A page load keeps the session (a logged-in user stays logged in).
      await old.send('GET', '/dashboard', undefined, { accept: 'text/html' })
      expect((await old.send('GET', '/user')).status).toBe(200)
      // Without the page (no cookie yet), the same POST is refused.
      const fresh = new Client(app.url, null)
      fresh.origin = app.url
      expectMismatch(await fresh.send('POST', '/login', { email: 'asha@example.com', password }))
    })

    test('#7 the login limit holds when 20 tries come at the same time', async () => {
      await register()
      const tool = new Client(app.url, null)
      const answers = await Promise.all(
        Array.from({ length: 20 }, () =>
          tool.send('POST', '/login', { email: 'asha@example.com', password: 'wrong' }),
        ),
      )
      const statuses = answers.map((answer) => answer.status)
      expect(statuses.filter((status) => status === 422)).toHaveLength(5)
      expect(statuses.filter((status) => status === 429)).toHaveLength(15)
      // The right password is refused too until the window ends.
      expect(
        (await tool.send('POST', '/login', { email: 'asha@example.com', password })).status,
      ).toBe(429)
    })

    test('#8 trusted proxies: X-Forwarded-* count only from TRUSTED_PROXIES (none by default)', async () => {
      const forwarded = {
        'x-forwarded-for': '203.0.113.9',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'shop.example.com',
      }
      const tool = new Client(app.url, null)
      const direct = await tool.send('GET', '/client', undefined, forwarded)
      expect(direct.status).toBe(200)
      expect((direct.body as { ip: string }).ip).toMatch(/127\.0\.0\.1|::1/)
      expect((direct.body as { path: string }).path).toBe(`${app.url}/api/client`)

      for (const trusted of ['*', '127.0.0.1, ::1, ::ffff:127.0.0.1', 'loopback']) {
        vi.stubEnv('TRUSTED_PROXIES', trusted)
        const proxied = await startApp(join(appFolder, 'bootstrap/app.ts'), {
          port: 0,
          logs: false,
        })
        try {
          const answer = await new Client(proxied.url, null).send(
            'GET',
            '/client',
            undefined,
            forwarded,
          )
          expect(answer.body, trusted).toEqual({
            ip: '203.0.113.9',
            path: 'https://shop.example.com/api/client',
          })
        } finally {
          await proxied.close()
          vi.stubEnv('TRUSTED_PROXIES', '')
        }
      }
    })

    test('low: listing and revoking tokens needs the session, or a token that can do everything', async () => {
      const { browser } = await register()
      const limited = (
        await browser.send('POST', '/tokens', { name: 'phone', abilities: ['posts:read'] })
      ).body as { token: string; id: number }
      const full = (await browser.send('POST', '/tokens', { name: 'cli' })).body as {
        token: string
        id: number
      }
      const phone = new Client(app.url, null)
      const asPhone = { authorization: `Bearer ${limited.token}` }
      expect((await phone.send('GET', '/tokens', undefined, asPhone)).status).toBe(403)
      expect((await phone.send('DELETE', `/tokens/${full.id}`, undefined, asPhone)).status).toBe(
        403,
      )
      const asCli = { authorization: `Bearer ${full.token}` }
      expect((await phone.send('GET', '/tokens', undefined, asCli)).status).toBe(200)
      expect((await browser.send('GET', '/tokens')).body).toHaveLength(2)
    })

    test('API tokens: create, use, abilities, revoke, stored as SHA-256; a token client needs no CSRF', async () => {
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

      // A client with only the token: not stateful (no page of the app), so no CSRF check.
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
