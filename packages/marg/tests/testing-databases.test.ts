/**
 * marg/testing's database part on every test database: SQLite always, PostgreSQL and MySQL when
 * their URLs are set (db-helpers.ts). Each test runs in a transaction that is never committed;
 * PostgreSQL and MySQL use a copy of the database per Vitest worker (`<name>_test_<worker>`).
 */
import { join } from 'node:path'
import { sql } from 'kysely'
import { afterAll, beforeAll } from 'vitest'
import { checkConnection, openDatabase } from '../src/db/connect.js'
import { DB } from '../src/db/index.js'
import type { ServerSettings } from '../src/db/settings.js'
import { describe, expect, test } from '../src/testing/index.js'
import { testDatabases } from './db-helpers.js'
import { Post } from './fixtures/testing-app/src/models/Post.js'
import { User } from './fixtures/testing-app/src/models/User.js'

test.override({ appFolder: join(import.meta.dirname, 'fixtures/testing-app') })

const worker = process.env.VITEST_POOL_ID ?? '1'

for (const database of testDatabases()) {
  describe(`on ${database.driver}`, () => {
    beforeAll(() => {
      process.env.DATABASE_URL = database.driver === 'sqlite' ? '' : database.url
    })
    afterAll(() => {
      delete process.env.DATABASE_URL
    })

    test('a test writes rows (in its transaction)', async ({ app }) => {
      const user = await User.factory().create({ email: 'one@example.com' })
      ;(await app.actingAs(user).postJson('/api/posts', { title: 'Hi' })).assertCreated()
      await app.assertDatabaseHas('posts', { title: 'Hi', userId: user.id })
      await app.assertDatabaseCount('users', 1)

      const settings = DB.settings
      expect(settings?.driver).toBe(database.driver)
      if (settings?.driver === 'sqlite') {
        expect(settings.file).toBe(':memory:')
        return
      }
      // A copy of the database for this worker.
      const server = settings as ServerSettings
      expect(server.database).toBe(`marg_test_test_${worker}`)
      // Another connection sees nothing: the test's transaction is never committed.
      const outside = await openDatabase(server, import.meta.dirname)
      try {
        await checkConnection(outside)
        const rows = await outside.selectFrom('users').selectAll().execute()
        expect(rows).toEqual([])
        const state = await outside.selectFrom('marg_test_state').selectAll().execute()
        expect(state).toHaveLength(1)
      } finally {
        await outside.destroy()
      }
    })

    test('the next test starts empty: the last one was rolled back', async ({ app }) => {
      await app.assertDatabaseEmpty('users')
      await app.assertDatabaseEmpty('posts')
      // The same email again: no clash with the first test's row.
      await User.factory().create({ email: 'one@example.com' })
      await app.assertDatabaseCount('users', 1)
    })

    test('DB.transaction() in a request is a savepoint in the test transaction', async ({
      app,
    }) => {
      const user = await User.factory().create()
      ;(await app.actingAs(user).postJson('/api/posts-nested'))
        .assertCreated()
        .assertExactJson({ titles: ['kept'] })
      await app.assertDatabaseMissing('posts', { title: 'undone' })
    })

    test('seeders and time travel work on it', async ({ app }) => {
      app.travelTo(new Date('2031-05-06T07:08:09Z'))
      await app.seed()
      const posts = await Post.query().get()
      expect(posts).toHaveLength(2)
      expect(posts[0]?.createdAt).toEqual(new Date('2031-05-06T07:08:09Z'))
      await app.assertDatabaseHas('users', { email: 'test@example.com' })
      const [row] = await DB.kysely()
        .selectFrom('posts')
        .select(sql<number>`count(*)`.as('count'))
        .execute()
      expect(Number(row?.count)).toBe(2)
    })
  })
}
