/**
 * The model types, as an app sees them. `pnpm test` type-checks this file first; the functions
 * below never run (they only need to compile).
 */
import { expect, expectTypeOf, test } from 'vitest'
import { DB } from '../src/db/index.js'
import {
  type JsonValue,
  type Loaded,
  Model,
  type ModelFactory,
  type NewAttributes,
  type Paginator,
  type Query,
} from '../src/orm/index.js'
import type { Comment } from './fixtures/models-app/src/models/Comment.js'
import { Post } from './fixtures/models-app/src/models/Post.js'
import type { Tag } from './fixtures/models-app/src/models/Tag.js'
import { User } from './fixtures/models-app/src/models/User.js'

async function fieldsAndQueries() {
  const posts = await Post.query().where('published', true).with('author').latest().take(10).get()
  const post = posts[0] as (typeof posts)[number]

  // Fields come from database/types.ts: camelCase, with casts from the column types.
  expectTypeOf(post.id).toEqualTypeOf<number>()
  expectTypeOf(post.title).toEqualTypeOf<string>()
  expectTypeOf(post.userId).toEqualTypeOf<number>()
  expectTypeOf(post.published).toEqualTypeOf<boolean>()
  expectTypeOf(post.meta).toEqualTypeOf<JsonValue | null>()
  expectTypeOf(post.publishOn).toEqualTypeOf<Date | null>()
  expectTypeOf(post.createdAt).toEqualTypeOf<Date | null>()

  // Typos are editor errors.
  // @ts-expect-error 'titel' is not a column
  Post.query().where('titel', 'Hello')
  // @ts-expect-error published is a boolean
  Post.query().where('published', 'yes')
  // @ts-expect-error 'between' is not an operator
  Post.query().where('votes', 'between', 1)
  // @ts-expect-error 'titel' is not a column
  Post.query().orderBy('titel')
  // @ts-expect-error posts has no 'name'
  post.name

  expectTypeOf(Post.query()).toEqualTypeOf<Query<Post>>()
  expectTypeOf(await Post.find(1)).toEqualTypeOf<Post | null>()
  expectTypeOf(await Post.findOrFail(1)).toEqualTypeOf<Post>()
  expectTypeOf(await Post.first()).toEqualTypeOf<Post | null>()
  expectTypeOf(await Post.firstWhere('votes', '>', 1)).toEqualTypeOf<Post | null>()
  expectTypeOf(await Post.all()).toEqualTypeOf<Post[]>()
  expectTypeOf(await Post.query().count()).toEqualTypeOf<number>()
  expectTypeOf(await Post.query().paginate(5)).toEqualTypeOf<Paginator<Post>>()
  // @ts-expect-error ids are numbers
  await Post.find('1')
}

function missingTable() {
  // A table that is not in database/types.ts: the type error says what to do.
  // @ts-expect-error Table 'nope' is not in database/types.ts. Run: marg db:types
  class Nope extends Model<'nope'> {}
  class Fine extends Model<'posts'> {}
  return [Nope, Fine]
}

async function writing() {
  const post = await Post.create({ title: 'Hello', userId: 1 })
  expectTypeOf(post).toEqualTypeOf<Post>()
  // @ts-expect-error title is required
  await Post.create({ userId: 1 })
  // @ts-expect-error 'titel' is not a column
  await Post.create({ titel: 'Hello', userId: 1 })
  await post.update({ published: true, meta: { tags: ['a'] }, publishOn: new Date() })
  // @ts-expect-error published is a boolean
  await post.update({ published: 1 })
  const fields: NewAttributes<'posts'> = { title: 'x', userId: 1 }
  await Post.create(fields)
  await Post.query().where('published', false).update({ votes: 0 })
  await Post.destroy([1, 2])
}

async function relations() {
  const post = await Post.query().with('author', 'editor', 'comments.user', 'tags').firstOrFail()
  // `with` changes the result type: a loaded relation is data.
  expectTypeOf(post.author).toEqualTypeOf<User>()
  expectTypeOf(post.editor).toEqualTypeOf<User | null>() // editor_id is nullable
  expectTypeOf(post.comments).toEqualTypeOf<Loaded<Comment, 'user'>[]>()
  expectTypeOf(post.comments[0]?.user).toEqualTypeOf<User | undefined>()
  expectTypeOf(post.tags).toEqualTypeOf<Tag[]>()

  // Without `with`, the relation is not data: reading from it is an editor error.
  const plain = await Post.findOrFail(1)
  // @ts-expect-error author is not loaded (it is the relation method)
  plain.author.email
  // @ts-expect-error a typo in a relation name
  Post.query().with('autor')
  // @ts-expect-error a typo in a nested relation name
  Post.query().with('comments.usr')
  // @ts-expect-error a column is not a relation
  Post.query().with('title')

  // Relation queries.
  expectTypeOf(await plain.comments().where('approved', true).get()).toEqualTypeOf<Comment[]>()
  expectTypeOf(await plain.author().first()).toEqualTypeOf<User | null>()
  const user = await User.findOrFail(1)
  expectTypeOf(await user.posts().create({ title: 'x' })).toEqualTypeOf<Post>()
  expectTypeOf(await user.posts().published().get()).toEqualTypeOf<Post[]>()
  await plain.tags().attach([1, 2])
  await plain.tags().sync([1])
  expectTypeOf((await plain.load('author')).author).toEqualTypeOf<User>()
  expectTypeOf((await Post.query().with('author').paginate()).data[0]?.author).toEqualTypeOf<
    User | undefined
  >()

  // A loaded model still fits where a model is expected.
  const takesPost = (_post: Post) => {}
  takesPost(plain)
}

async function scopesAndTransactions() {
  expectTypeOf(await Post.query().published().popular(5).get()).toEqualTypeOf<Post[]>()
  expectTypeOf(await Post.query().with('author').published().get()).toEqualTypeOf<
    Loaded<Post, 'author'>[]
  >()
  // @ts-expect-error popular takes a number
  Post.query().popular('many')

  const id = await DB.transaction(async () => (await Post.create({ title: 'x', userId: 1 })).id)
  expectTypeOf(id).toEqualTypeOf<number>()
  await DB.transaction(async () => {}, { attempts: 3 })
}

async function factories() {
  expectTypeOf(await User.factory().create()).toEqualTypeOf<User>()
  expectTypeOf(await User.factory().count(3).make()).toEqualTypeOf<User[]>()
  expectTypeOf(User.factory().unverified()).toEqualTypeOf<
    ModelFactory<User, { unverified: () => { emailVerifiedAt: null } }>
  >()
  // @ts-expect-error the User factory has no state 'admin'
  User.factory().admin()
  // @ts-expect-error 'nam' is not a column
  await User.factory().create({ nam: 'x' })
  await User.factory().has(Post.factory().count(2), 'posts').create()
  await Post.factory().for(User.factory(), 'author').create()
}

test('the model types compile (checked by tsc before the tests run)', () => {
  expect([
    fieldsAndQueries,
    missingTable,
    writing,
    relations,
    scopesAndTransactions,
    factories,
  ]).toHaveLength(6)
})
