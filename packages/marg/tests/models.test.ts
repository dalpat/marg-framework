/**
 * The model layer on every test database: SQLite always, PostgreSQL and MySQL when their URLs
 * are set (see db-helpers.ts). The models, migrations and factories are in fixtures/models-app.
 */
import { join } from 'node:path'
import { NotFoundException } from '@nestjs/common'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, expectTypeOf, test } from 'vitest'
import { appCodeToken } from '../src/core/app-code.js'
import { type FacadeRoot, startFacadeRoot, stopFacadeRoot } from '../src/core/facade.js'
import { checkConnection, createDatabase, openDatabase } from '../src/db/connect.js'
import { DatabaseManager, DB } from '../src/db/manager.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import type { AnyKysely } from '../src/db/schema.js'
import {
  type JsonValue,
  type Loaded,
  ModelError,
  ModelNotFoundException,
  Paginator,
  RelationNotLoadedError,
} from '../src/orm/index.js'
import { settingsFor, type TestDatabase, testDatabases } from './db-helpers.js'
import { Comment } from './fixtures/models-app/src/models/Comment.js'
import { Post } from './fixtures/models-app/src/models/Post.js'
import { Profile } from './fixtures/models-app/src/models/Profile.js'
import { Tag } from './fixtures/models-app/src/models/Tag.js'
import { User } from './fixtures/models-app/src/models/User.js'

const fixture = join(import.meta.dirname, 'fixtures/models-app')

/**
 * A database of its own for this file (PostgreSQL and MySQL), so it never clashes with the other
 * test files that run at the same time. SQLite runs in memory.
 */
async function openModelsDatabase(database: TestDatabase) {
  let url = database.url
  let admin: AnyKysely | undefined
  let name: string | undefined
  if (database.driver !== 'sqlite') {
    name = `marg_models_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    const serverUrl = new URL(database.url)
    serverUrl.pathname = `/${name}`
    url = serverUrl.toString()
    await createDatabase(settingsFor(url), import.meta.dirname)
    admin = await openDatabase(settingsFor(database.url), import.meta.dirname)
  }
  const settings = settingsFor(url)
  const db = await openDatabase(settings, import.meta.dirname)
  await checkConnection(db)
  return {
    settings,
    db,
    async drop() {
      await db.destroy()
      if (admin !== undefined && name !== undefined) {
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
    },
  }
}

for (const database of testDatabases()) {
  describe(`models on ${database.driver}`, () => {
    let opened: Awaited<ReturnType<typeof openModelsDatabase>>
    let facades: FacadeRoot
    let queries: string[] = []
    let welcomeTagAfterMigrations: string | undefined

    beforeAll(async () => {
      opened = await openModelsDatabase(database)
      facades = startFacadeRoot()
      facades.bind(appCodeToken, { directory: fixture, extension: '.ts' })
      facades.bind(DatabaseManager, DatabaseManager.using(opened.settings, opened.db))
      // The fixture's migrations, from their files. One of them adds a tag with a model.
      await new Migrator(
        opened.db,
        opened.settings,
        findMigrationFiles({ directory: fixture, extension: '.ts' }),
      ).migrate()
      welcomeTagAfterMigrations = (await Tag.first())?.name
      // From here on, every query is counted.
      const counted = opened.db.withPlugin({
        transformQuery: (args) => {
          queries.push(args.node.kind)
          return args.node
        },
        transformResult: async (args) => args.result,
      })
      facades.bind(DatabaseManager, DatabaseManager.using(opened.settings, counted))
    })

    afterAll(async () => {
      stopFacadeRoot(facades)
      await opened?.drop()
    })

    beforeEach(async () => {
      const db = DB.kysely() as unknown as AnyKysely
      for (const table of ['post_tag', 'comments', 'profiles', 'posts', 'tags', 'users']) {
        await db.deleteFrom(table).execute()
      }
      queries = []
    })

    const newUser = (name = 'Asha', email = `${name.toLowerCase()}@example.com`) =>
      User.create({ name, email, password: 'secret' })

    test('a migration can use models: they run on its connection and transaction', () => {
      expect(welcomeTagAfterMigrations).toBe('welcome')
    })

    test('create, find, save, update, refresh and delete', async () => {
      const user = await newUser()
      expect(user).toBeInstanceOf(User)
      expect(user.id).toBeTypeOf('number')
      // The database's defaults come back, and timestamps are filled (whole seconds).
      const post = await Post.create({ title: 'Hello', userId: user.id })
      expect(post.published).toBe(false)
      expect(post.votes).toBe(0)
      expect(post.createdAt).toBeInstanceOf(Date)
      expect(post.createdAt?.getMilliseconds()).toBe(0)
      expect(post.updatedAt).toEqual(post.createdAt)

      const found = await Post.findOrFail(post.id)
      expect(found.title).toBe('Hello')
      expect(found.userId).toBe(user.id)
      expect(await Post.find(post.id + 1000)).toBeNull()

      found.title = 'Changed'
      queries = []
      await found.save()
      expect(queries).toEqual(['UpdateQueryNode'])
      queries = []
      await found.save() // nothing changed: no query
      expect(queries).toEqual([])

      await post.update({ votes: 5 })
      await post.refresh()
      expect(post.title).toBe('Changed')
      expect(post.votes).toBe(5)

      const draft = new Post({ title: 'Draft', userId: user.id })
      expect(draft.id).toBeUndefined()
      await draft.save()
      expect(draft.id).toBeTypeOf('number')

      await draft.delete()
      expect(await Post.find(draft.id)).toBeNull()
      expect(await Post.count()).toBe(1)
      expect(await Post.destroy([post.id])).toBe(1)
      expect(await Post.count()).toBe(0)
    })

    test('casts come from the column types: booleans, dates and JSON', async () => {
      const user = await newUser()
      const publishedAt = new Date('2026-12-10T09:30:00Z')
      const post = await Post.create({
        title: 'Typed',
        userId: user.id,
        published: true,
        meta: { tags: ['a', 'b'], score: 1.5, nested: { ok: true } },
        publishedAt,
        publishOn: '2026-12-24',
      })
      const read = await Post.findOrFail(post.id)
      expect(read.published).toBe(true)
      expect(read.meta).toEqual({ tags: ['a', 'b'], score: 1.5, nested: { ok: true } })
      expect(read.publishedAt).toBeInstanceOf(Date)
      expect(read.publishedAt?.getTime()).toBe(publishedAt.getTime())
      expect(read.publishOn).toBeInstanceOf(Date)
      expectTypeOf(read.published).toEqualTypeOf<boolean>()
      expectTypeOf(read.meta).toEqualTypeOf<JsonValue | null>()
      expectTypeOf(read.publishedAt).toEqualTypeOf<Date | null>()

      // A JSON array, and a boolean in a where.
      await read.update({ meta: [1, 'two', null], published: false })
      const again = await Post.query().where('published', false).firstOrFail()
      expect(again.meta).toEqual([1, 'two', null])
      expect(await Post.query().where('published', true).count()).toBe(0)

      // DB.kysely() (the way out) gives what the database stores.
      const raw = await DB.kysely()
        .selectFrom('posts')
        .select(['published'])
        .executeTakeFirstOrThrow()
      expect(raw.published).toBe(database.driver === 'pgsql' ? false : 0)
    })

    test('names are camelCase in TypeScript and snake_case in the database; JSON hides hidden fields', async () => {
      const user = await newUser()
      await user.update({ rememberToken: 'token', emailVerifiedAt: new Date() })
      const row = await DB.kysely()
        .selectFrom('users')
        .select(['remember_token'])
        .executeTakeFirstOrThrow()
      expect(row.remember_token).toBe('token')

      const json = JSON.parse(JSON.stringify(user))
      expect(Object.keys(json).sort()).toEqual([
        'createdAt',
        'email',
        'emailVerifiedAt',
        'id',
        'name',
        'updatedAt',
      ])
      expect(json.password).toBeUndefined()
    })

    test('the query API', async () => {
      const user = await newUser()
      const make = (title: string, votes: number, published = false) =>
        Post.create({ title, votes, published, userId: user.id })
      const a = await make('Alpha', 10, true)
      const b = await make('Beta', 50)
      const c = await make('Gamma', 200, true)

      const titles = (posts: Post[]) => posts.map((post) => post.title)
      expect(titles(await Post.query().where('votes', '>', 20).orderBy('votes').get())).toEqual([
        'Beta',
        'Gamma',
      ])
      expect(titles(await Post.where('published', true).orderBy('title', 'desc').get())).toEqual([
        'Gamma',
        'Alpha',
      ])
      // AND binds before OR, like SQL and Laravel; a function makes a group in brackets.
      expect(
        titles(
          await Post.query()
            .where('title', 'Alpha')
            .orWhere('votes', '>=', 50)
            .where('published', true)
            .orderBy('id')
            .get(),
        ),
      ).toEqual(['Alpha', 'Gamma'])
      expect(
        titles(
          await Post.query()
            .where((query) => query.where('title', 'Alpha').orWhere('votes', '>=', 50))
            .where('published', false)
            .get(),
        ),
      ).toEqual(['Beta'])
      expect(titles(await Post.where({ published: true, votes: 10 }).get())).toEqual(['Alpha'])
      expect(titles(await Post.whereIn('id', [a.id, c.id]).orderBy('id').get())).toEqual([
        'Alpha',
        'Gamma',
      ])
      expect(titles(await Post.query().whereNotIn('id', [a.id, c.id]).get())).toEqual(['Beta'])
      expect(await Post.whereIn('id', []).count()).toBe(0)
      expect(titles(await Post.query().where('title', 'like', '%amm%').get())).toEqual(['Gamma'])

      await b.update({ body: 'text' })
      expect(titles(await Post.whereNotNull('body').get())).toEqual(['Beta'])
      expect(await Post.whereNull('body').count()).toBe(2)
      expect(await Post.query().where('body', null).count()).toBe(2)

      expect(titles(await Post.query().orderBy('id').skip(1).take(1).get())).toEqual(['Beta'])
      expect(titles(await Post.query().orderBy('id').skip(2).get())).toEqual(['Gamma'])
      expect((await Post.latest('votes').first())?.title).toBe('Gamma')
      expect((await Post.oldest('votes').first())?.title).toBe('Alpha')
      expect((await Post.firstWhere('votes', '>', 100))?.title).toBe('Gamma')
      expect(await Post.firstWhere('title', 'Nope')).toBeNull()
      expect(await Post.query().where('votes', '>', 1000).exists()).toBe(false)
      expect(await Post.query().where('votes', '>', 100).exists()).toBe(true)
      expect((await Post.all()).length).toBe(3)

      // Changes and deletes without reading models.
      expect(await Post.query().where('published', false).update({ votes: 1 })).toBe(1)
      expect((await Post.findOrFail(b.id)).votes).toBe(1)
      expect(await Post.query().where('votes', 1).delete()).toBe(1)
      expect(await Post.count()).toBe(2)

      // A typo is an editor error; in plain JavaScript it is a clear error.
      // @ts-expect-error 'titel' is not a column of posts
      const typo = Post.query().where('titel', 'x').get()
      await expect(typo).rejects.toThrow(ModelError)
      await expect(
        Post.query()
          .where('titel' as 'title', 'x')
          .get(),
      ).rejects.toThrow("Post has no column 'titel' (table 'posts').")
    })

    test('findOrFail and firstOrFail throw Nest’s NotFoundException (404)', async () => {
      const missing = Post.findOrFail(123456)
      await expect(missing).rejects.toThrow(ModelNotFoundException)
      await expect(missing).rejects.toThrow(NotFoundException)
      await expect(missing).rejects.toThrow('No Post found with id 123456.')
      const error = await Post.query()
        .firstOrFail()
        .catch((caught: unknown) => caught)
      expect((error as NotFoundException).getStatus()).toBe(404)
    })

    test('an id that is not a whole number finds nothing (404), on every database', async () => {
      // What `Number(id)` makes of `/posts/abc`, `/posts/1.5` and `/posts/99999999999999999999`.
      for (const id of [Number('abc'), 1.5, Number('99999999999999999999'), Infinity]) {
        queries = []
        expect(await Post.find(id)).toBeNull()
        expect(queries).toEqual([])
        const missing = Post.findOrFail(id)
        await expect(missing).rejects.toThrow(ModelNotFoundException)
      }
    })

    test('paginate gives one page and the total, and serializes like Laravel (camelCase)', async () => {
      const user = await newUser()
      for (let index = 1; index <= 5; index += 1) {
        await Post.create({ title: `Post ${index}`, userId: user.id })
      }
      queries = []
      const page = await Post.query().orderBy('id').paginate(2, 2)
      expect(queries.length).toBe(2) // count + page
      expect(page).toBeInstanceOf(Paginator)
      const json = JSON.parse(JSON.stringify(page))
      expect({ ...json, data: json.data.map((post: { title: string }) => post.title) }).toEqual({
        data: ['Post 3', 'Post 4'],
        currentPage: 2,
        perPage: 2,
        total: 5,
        lastPage: 3,
        from: 3,
        to: 4,
        // Outside a request the links have no host.
        path: '/',
        firstPageUrl: '/?page=1',
        lastPageUrl: '/?page=3',
        nextPageUrl: '/?page=3',
        prevPageUrl: '/?page=1',
        links: [
          { url: '/?page=1', label: '« Previous', page: 1, active: false },
          { url: '/?page=1', label: '1', page: 1, active: false },
          { url: '/?page=2', label: '2', page: 2, active: true },
          { url: '/?page=3', label: '3', page: 3, active: false },
          { url: '/?page=3', label: 'Next »', page: 3, active: false },
        ],
      })
      const empty = await Post.query().where('votes', 99).paginate()
      expect(empty.toJSON()).toEqual({
        data: [],
        currentPage: 1,
        perPage: 15,
        total: 0,
        lastPage: 1,
        from: null,
        to: null,
        path: '/',
        firstPageUrl: '/?page=1',
        lastPageUrl: '/?page=1',
        nextPageUrl: null,
        prevPageUrl: null,
        links: [
          { url: null, label: '« Previous', page: null, active: false },
          { url: '/?page=1', label: '1', page: 1, active: true },
          { url: null, label: 'Next »', page: null, active: false },
        ],
      })
    })

    test('belongsTo, hasMany and hasOne; relation queries', async () => {
      const asha = await newUser('Asha')
      const ravi = await newUser('Ravi')
      const post = await asha.posts().create({ title: 'By Asha' })
      expect(post).toBeInstanceOf(Post)
      expect(post.userId).toBe(asha.id)
      await Comment.create({ postId: post.id, userId: ravi.id, body: 'Nice', approved: true })
      await Comment.create({ postId: post.id, userId: ravi.id, body: 'Hidden', approved: false })
      await Profile.create({ userId: asha.id, bio: 'Writer' })

      expect((await post.author().firstOrFail()).name).toBe('Asha')
      expect(await post.comments().count()).toBe(2)
      expect(
        (await post.comments().where('approved', true).get()).map((comment) => comment.body),
      ).toEqual(['Nice'])
      expect((await post.approvedComments().get()).map((comment) => comment.body)).toEqual(['Nice'])
      expect((await asha.profile().first())?.bio).toBe('Writer')
      expect(await ravi.profile().first()).toBeNull()
      expect(await ravi.posts().count()).toBe(0)

      // associate sets the key (save stores it).
      post.editor().associate(ravi)
      expect(post.editorId).toBe(ravi.id)
      await post.save()
      expect((await Post.query().with('editor').findOrFail(post.id)).editor?.name).toBe('Ravi')
    })

    test('with() loads relations with one query each, and types the result', async () => {
      const asha = await newUser('Asha')
      const ravi = await newUser('Ravi')
      for (const title of ['One', 'Two']) {
        const post = await Post.create({ title, userId: asha.id })
        await Comment.create({ postId: post.id, userId: ravi.id, body: `${title}!` })
      }
      await Profile.create({ userId: asha.id, bio: 'Writer' })

      queries = []
      const posts = await Post.query()
        .with('author', 'editor', 'comments.user', 'approvedComments')
        .orderBy('id')
        .get()
      // posts + author + editor (no keys: no query) + comments + their users + approvedComments
      expect(queries).toEqual([
        'SelectQueryNode',
        'SelectQueryNode',
        'SelectQueryNode',
        'SelectQueryNode',
        'SelectQueryNode',
      ])
      const [first] = posts
      expect(first?.author.name).toBe('Asha')
      expect(first?.editor).toBeNull()
      expect(first?.comments.map((comment) => comment.body)).toEqual(['One!'])
      expect(first?.comments[0]?.user.name).toBe('Ravi')
      expectTypeOf(posts).toEqualTypeOf<
        Loaded<Post, 'author' | 'editor' | 'comments.user' | 'approvedComments'>[]
      >()
      expectTypeOf(posts[0]?.editor).toEqualTypeOf<User | null | undefined>()

      // The loaded relations go out as JSON; unloaded ones do not.
      const json = JSON.parse(JSON.stringify(first))
      expect(json.author.name).toBe('Asha')
      expect(json.author.password).toBeUndefined()
      expect(json.comments[0].user.name).toBe('Ravi')
      expect(json.tags).toBeUndefined()

      const users = await User.query().with('profile', 'posts').orderBy('id').get()
      expect(
        users.map((user) => [user.name, user.profile?.bio ?? null, user.posts.length]),
      ).toEqual([
        ['Asha', 'Writer', 2],
        ['Ravi', null, 0],
      ])

      // load() on a model that is already there.
      const plain = await Post.query().orderBy('id').firstOrFail()
      const loaded = await plain.load('author')
      expect(loaded.author.name).toBe('Asha')
      expect(plain.relationLoaded('author')).toBe(true)
      expect(plain.relationLoaded('comments')).toBe(false)
    })

    test('reading a relation that is not loaded throws a clear error (no hidden queries)', async () => {
      const user = await newUser()
      const post = await Post.create({ title: 'Lonely', userId: user.id })
      queries = []
      const readName = () => (post.author as unknown as User).name
      expect(readName).toThrow(RelationNotLoadedError)
      expect(readName).toThrow(
        "The relation 'author' of Post is not loaded, and Marg never loads it behind your back " +
          "(no hidden queries). Load it with the query: Post.query().with('author'), or on the " +
          "model: await post.load('author').",
      )
      expect(queries).toEqual([])
      // The method still gives the relation's query.
      expect((await post.author().first())?.id).toBe(user.id)
      // An unknown relation name is a clear error too.
      await expect(
        Post.query()
          .with('nope' as 'author')
          .get(),
      ).rejects.toThrow("Post has no relation 'nope'. Its relations are: author, editor,")
    })

    test('belongsToMany: attach, detach, sync and loading', async () => {
      const user = await newUser()
      const post = await Post.create({ title: 'Tagged', userId: user.id })
      const [news, tech, life] = await Promise.all(
        ['news', 'tech', 'life'].map((name) => Tag.create({ name })),
      )
      if (news === undefined || tech === undefined || life === undefined) throw new Error()

      await post.tags().attach([news.id, tech])
      expect((await post.tags().orderBy('name').get()).map((tag) => tag.name)).toEqual([
        'news',
        'tech',
      ])
      expect(await post.tags().detach(news)).toBe(1)
      expect(await post.tags().sync([tech.id, life.id])).toEqual({
        attached: [life.id],
        detached: [],
      })
      expect(await post.tags().sync([life])).toEqual({ attached: [], detached: [tech.id] })

      const other = await Post.create({ title: 'Other', userId: user.id })
      await other.tags().attach([news.id, life.id])
      const posts = await Post.query().with('tags').orderBy('id').get()
      expect(posts.map((item) => item.tags.map((tag) => tag.name).sort())).toEqual([
        ['life'],
        ['life', 'news'],
      ])
      const tags = await Tag.query().with('posts').where('name', 'life').get()
      expect(tags[0]?.posts.map((item) => item.title).sort()).toEqual(['Other', 'Tagged'])
      expect(await post.tags().detach()).toBe(1)
      expect(await post.tags().count()).toBe(0)
    })

    test('scopes: scopePublished(query) on the model is query.published()', async () => {
      const user = await newUser()
      await Post.create({ title: 'Draft', userId: user.id, votes: 500 })
      await Post.create({ title: 'Live', userId: user.id, published: true, votes: 5 })
      await Post.create({ title: 'Hit', userId: user.id, published: true, votes: 300 })

      const titles = (posts: { title: string }[]) => posts.map((post) => post.title).sort()
      expect(titles(await Post.query().published().get())).toEqual(['Hit', 'Live'])
      expect(titles(await Post.query().published().popular().get())).toEqual(['Hit'])
      expect(titles(await Post.query().popular(400).get())).toEqual(['Draft'])
      expect(titles(await Post.query().with('author').published().popular(1).get())).toEqual([
        'Hit',
        'Live',
      ])
      expect(titles(await user.posts().published().get())).toEqual(['Hit', 'Live'])
      expect(
        titles(
          await Post.query()
            .scope((query) => query.where('votes', '<', 10))
            .get(),
        ),
      ).toEqual(['Live'])
      // @ts-expect-error a typo in a scope name
      expect(() => Post.query().publishd()).toThrow()
    })

    test('transactions: commit, rollback, savepoints, and no trx to pass around', async () => {
      const user = await newUser()
      // Code in "another file" that knows nothing about transactions.
      const createPost = (title: string) => Post.create({ title, userId: user.id })

      await DB.transaction(async () => {
        await createPost('Committed')
      })
      expect(await Post.count()).toBe(1)

      await expect(
        DB.transaction(async () => {
          await createPost('Undone')
          expect(await Post.count()).toBe(2) // seen inside the transaction
          throw new Error('stop')
        }),
      ).rejects.toThrow('stop')
      expect(await Post.count()).toBe(1)

      // A transaction inside a transaction is a savepoint: only the inner part is undone.
      await DB.transaction(async () => {
        await createPost('Outer')
        await DB.transaction(async () => {
          await createPost('Inner')
          throw new Error('inner')
        }).catch(() => {})
        await DB.transaction(async () => {
          await createPost('Inner kept')
        })
        // DB.kysely() is the transaction too.
        const rows = await DB.kysely().selectFrom('posts').select('title').execute()
        expect(rows.map((row) => row.title).sort()).toEqual(['Committed', 'Inner kept', 'Outer'])
      })
      expect((await Post.all()).map((post) => post.title).sort()).toEqual([
        'Committed',
        'Inner kept',
        'Outer',
      ])

      // attempts: a deadlock (or a conflict) runs the work again.
      let runs = 0
      const result = await DB.transaction(
        async () => {
          runs += 1
          await createPost(`Attempt ${runs}`)
          if (runs === 1) throw Object.assign(new Error('deadlock'), { code: '40P01' })
          return 'done'
        },
        { attempts: 3 },
      )
      expect(result).toBe('done')
      expect(runs).toBe(2)
      expect(await Post.where('title', 'Attempt 1').exists()).toBe(false)
      expect(await Post.where('title', 'Attempt 2').exists()).toBe(true)
      // Other errors are not tried again.
      runs = 0
      await expect(
        DB.transaction(
          async () => {
            runs += 1
            throw new Error('bug')
          },
          { attempts: 3 },
        ),
      ).rejects.toThrow('bug')
      expect(runs).toBe(1)
    })

    test('factories: make and create, count, states, for and has', async () => {
      const made = await User.factory().make()
      expect(made).toBeInstanceOf(User)
      expect(made.id).toBeUndefined()
      expect(await User.count()).toBe(0)

      const users = await User.factory().count(3).create()
      expectTypeOf(users).toEqualTypeOf<User[]>()
      expect(users.map((user) => typeof user.id)).toEqual(['number', 'number', 'number'])
      expect(await User.count()).toBe(3)

      const unverified = await User.factory().unverified().create({ name: 'Given' })
      expect(unverified.emailVerifiedAt).toBeNull()
      expect(unverified.name).toBe('Given')
      const stated = await User.factory().state({ name: 'From state' }).create()
      expect(stated.name).toBe('From state')

      // A field given as a factory creates its model (PostFactory: userId: User.factory()).
      const post = await Post.factory().published().create()
      expect(post.published).toBe(true)
      expect(await User.find(post.userId)).not.toBeNull()

      const author = users[0] as User
      const owned = await Post.factory().count(2).for(author, 'author').create()
      expect(owned.map((item) => item.userId)).toEqual([author.id, author.id])

      const withPosts = await User.factory().has(Post.factory().count(2)).create()
      expect(await withPosts.posts().count()).toBe(2)
      const tagged = await Post.factory().has(Tag.factory().count(3)).create()
      expect(await tagged.tags().count()).toBe(3)

      const comment = await Comment.factory().for(Post.factory()).create()
      expect(await Post.find(comment.postId)).not.toBeNull()

      await expect(
        (User.factory() as unknown as { nope(): { create(): Promise<unknown> } }).nope().create(),
      ).rejects.toThrow("The User factory has no state 'nope'. Its states: unverified.")
    })
  })
}
