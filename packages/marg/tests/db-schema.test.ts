import { expect, test } from 'vitest'
import { plural } from '../src/db/blueprint.js'
import { recordingSchema } from './db-helpers.js'

const createPosts = (table: import('../src/db/blueprint.js').Blueprint) => {
  table.id()
  table.foreignId('user_id').constrained().cascadeOnDelete()
  table.string('title')
  table.string('slug', 100).unique()
  table.text('body').nullable()
  table.integer('views').default(0).index()
  table.bigInteger('likes').default(0)
  table.boolean('published').default(false)
  table.decimal('price', 10, 2).nullable()
  table.date('published_on').nullable()
  table.dateTime('archived_at').nullable()
  table.json('meta').nullable()
  table.timestamps()
}

test('schema.create on PostgreSQL', async () => {
  const { schema, statements } = recordingSchema('pgsql')
  await schema.create('posts', createPosts)

  expect(statements).toEqual([
    'create table "posts" (' +
      '"id" bigserial primary key, ' +
      '"user_id" bigint not null, ' +
      '"title" varchar(255) not null, ' +
      '"slug" varchar(100) not null, ' +
      '"body" text, ' +
      '"views" integer default 0 not null, ' +
      '"likes" bigint default 0 not null, ' +
      '"published" boolean default false not null, ' +
      '"price" decimal(10, 2), ' +
      '"published_on" date, ' +
      '"archived_at" timestamp(0) without time zone, ' +
      '"meta" json, ' +
      '"created_at" timestamp(0) without time zone, ' +
      '"updated_at" timestamp(0) without time zone, ' +
      'constraint "posts_user_id_foreign" foreign key ("user_id") references "users" ("id") on delete cascade, ' +
      'constraint "posts_slug_unique" unique ("slug"))',
    'create index "posts_views_index" on "posts" ("views")',
  ])
})

test('schema.create on MySQL and MariaDB', async () => {
  const { schema, statements } = recordingSchema('mysql')
  await schema.create('posts', createPosts)

  expect(statements).toEqual([
    'create table `posts` (' +
      '`id` bigint unsigned not null primary key auto_increment, ' +
      '`user_id` bigint unsigned not null, ' +
      '`title` varchar(255) not null, ' +
      '`slug` varchar(100) not null, ' +
      '`body` text, ' +
      '`views` int default 0 not null, ' +
      '`likes` bigint default 0 not null, ' +
      '`published` tinyint(1) default 0 not null, ' +
      '`price` decimal(10, 2), ' +
      '`published_on` date, ' +
      '`archived_at` datetime, ' +
      '`meta` json, ' +
      '`created_at` timestamp, ' +
      '`updated_at` timestamp, ' +
      'constraint `posts_user_id_foreign` foreign key (`user_id`) references `users` (`id`) on delete cascade, ' +
      'constraint `posts_slug_unique` unique (`slug`))',
    'create index `posts_views_index` on `posts` (`views`)',
  ])
})

test('schema.create on SQLite: unique columns get a unique index (droppable later)', async () => {
  const { schema, statements } = recordingSchema('sqlite')
  await schema.create('posts', createPosts)

  expect(statements).toEqual([
    'create table "posts" (' +
      '"id" integer not null primary key autoincrement, ' +
      '"user_id" integer not null, ' +
      '"title" varchar not null, ' +
      '"slug" varchar not null, ' +
      '"body" text, ' +
      '"views" integer default 0 not null, ' +
      '"likes" integer default 0 not null, ' +
      '"published" tinyint(1) default 0 not null, ' +
      '"price" numeric(10, 2), ' +
      '"published_on" date, ' +
      '"archived_at" datetime, ' +
      '"meta" json, ' +
      '"created_at" datetime, ' +
      '"updated_at" datetime, ' +
      'constraint "posts_user_id_foreign" foreign key ("user_id") references "users" ("id") on delete cascade)',
    'create unique index "posts_slug_unique" on "posts" ("slug")',
    'create index "posts_views_index" on "posts" ("views")',
  ])
})

const alterPosts = (table: import('../src/db/blueprint.js').Blueprint) => {
  table.string('subtitle').nullable()
  table.string('code').nullable().unique()
  table.string('title', 500).nullable().change()
  table.renameColumn('body', 'content')
  table.dropColumn(['views', 'likes'])
  table.index(['title', 'published'])
  table.dropIndex(['views'])
  table.dropUnique('posts_slug_unique')
  table.foreign('editor_id').references('id').on('users').nullOnDelete()
  table.dropForeign(['user_id'])
}

test('schema.table on PostgreSQL', async () => {
  const { schema, statements } = recordingSchema('pgsql')
  await schema.table('posts', alterPosts)

  expect(statements).toEqual([
    'alter table "posts" add column "subtitle" varchar(255)',
    'alter table "posts" add column "code" varchar(255)',
    'alter table "posts" add constraint "posts_code_unique" unique ("code")',
    'alter table "posts" alter column "title" type varchar(500), alter column "title" drop not null, alter column "title" drop default',
    'alter table "posts" rename column "body" to "content"',
    'alter table "posts" drop column "views", drop column "likes"',
    'create index "posts_title_published_index" on "posts" ("title", "published")',
    'drop index "posts_views_index"',
    'alter table "posts" drop constraint "posts_slug_unique"',
    'alter table "posts" add constraint "posts_editor_id_foreign" foreign key ("editor_id") references "users" ("id") on delete set null',
    'alter table "posts" drop constraint "posts_user_id_foreign"',
  ])
})

test('schema.table on MySQL and MariaDB', async () => {
  const { schema, statements } = recordingSchema('mysql')
  await schema.table('posts', alterPosts)

  expect(statements).toEqual([
    'alter table `posts` add column `subtitle` varchar(255)',
    'alter table `posts` add column `code` varchar(255)',
    'create unique index `posts_code_unique` on `posts` (`code`)',
    'alter table `posts` modify column `title` varchar(500)',
    'alter table `posts` rename column `body` to `content`',
    'alter table `posts` drop column `views`, drop column `likes`',
    'create index `posts_title_published_index` on `posts` (`title`, `published`)',
    'drop index `posts_views_index` on `posts`',
    'drop index `posts_slug_unique` on `posts`',
    'alter table `posts` add constraint `posts_editor_id_foreign` foreign key (`editor_id`) references `users` (`id`) on delete set null',
    'alter table `posts` drop foreign key `posts_user_id_foreign`',
  ])
})

test('drop, dropIfExists and rename', async () => {
  const { schema, statements } = recordingSchema('pgsql')
  await schema.drop('posts')
  await schema.dropIfExists('posts')
  await schema.rename('posts', 'articles')

  expect(statements).toEqual([
    'drop table "posts"',
    'drop table if exists "posts"',
    'alter table "posts" rename to "articles"',
  ])
})

test('changes that were not awaited still run in order, and settle() reports their errors', async () => {
  const { schema, statements } = recordingSchema('sqlite')
  void schema.create('a', (table) => table.id())
  void schema.create('b', (table) => table.id())
  void schema.create('c', () => {})
  await expect(schema.settle()).rejects.toThrow("schema.create('c') needs at least one column.")

  expect(statements).toEqual([
    'create table "a" ("id" integer not null primary key autoincrement)',
    'create table "b" ("id" integer not null primary key autoincrement)',
  ])
})

test('foreignId().constrained() guesses the table like Laravel', () => {
  expect(plural('user')).toBe('users')
  expect(plural('category')).toBe('categories')
  expect(plural('status')).toBe('statuses')
  expect(plural('blog_post')).toBe('blog_posts')
  expect(plural('person')).toBe('people')
})

test('.primary(): a primary key that is not table.id() (like the sessions table), only in create', async () => {
  for (const [family, expected] of [
    [
      'pgsql',
      'create table "sessions" ("id" varchar(255) not null primary key, "last_activity" integer not null)',
    ],
    [
      'mysql',
      'create table `sessions` (`id` varchar(255) not null primary key, `last_activity` int not null)',
    ],
    [
      'sqlite',
      'create table "sessions" ("id" varchar not null primary key, "last_activity" integer not null)',
    ],
  ] as const) {
    const { schema, statements } = recordingSchema(family)
    await schema.create('sessions', (table) => {
      table.string('id').primary()
      table.integer('last_activity')
    })
    expect(statements, family).toEqual([expected])
    await expect(
      schema.table('sessions', (table) => {
        table.string('token').primary()
      }),
    ).rejects.toThrow(
      "The column 'token' can only be the primary key when the table is created: use .primary() in schema.create('sessions', …).",
    )
  }
})
