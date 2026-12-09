// Test 2: which table changes work on SQLite through Kysely, and does a "table rebuild" fix the rest?
// Usage: node sqlite-alter.mjs
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect, sql } from 'kysely'

async function freshDb() {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  const db = new Kysely({ dialect: new SqliteDialect({ database: sqlite }) })
  await db.schema.createTable('users').addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement()).addColumn('name', 'text').execute()
  await db.schema
    .createTable('posts')
    .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
    .addColumn('title', 'varchar(100)', (c) => c.notNull())
    .addColumn('slug', 'text', (c) => c.unique())
    .addColumn('views', 'integer')
    .addColumn('author_id', 'integer', (c) => c.references('users.id'))
    .addColumn('notes', 'text')
    .execute()
  await db.schema.createIndex('posts_views_index').on('posts').column('views').execute()
  await db.insertInto('users').values({ name: 'Ana' }).execute()
  await db.insertInto('posts').values({ title: 'Hello', slug: 'hello', views: 3, author_id: 1, notes: 'n' }).execute()
  return { db, sqlite }
}

const results = []
async function check(name, laravelMethod, build) {
  const { db } = await freshDb()
  const query = build(db)
  const sqlText = query.compile().sql
  try {
    await query.execute()
    results.push({ name, laravelMethod, ok: true, sqlText })
  } catch (e) {
    results.push({ name, laravelMethod, ok: false, sqlText, error: e.message })
  }
  await db.destroy()
}

const alter = (db) => db.schema.alterTable('posts')

await check('add nullable column', '$table->string(x)->nullable()', (db) => alter(db).addColumn('subtitle', 'text'))
await check('add NOT NULL column with default', '$table->integer(x)->default(0)', (db) => alter(db).addColumn('likes', 'integer', (c) => c.notNull().defaultTo(0)))
await check('add NOT NULL column, no default', '$table->string(x)', (db) => alter(db).addColumn('summary', 'text', (c) => c.notNull()))
await check('add UNIQUE column', '$table->string(x)->unique()', (db) => alter(db).addColumn('code', 'text', (c) => c.unique()))
await check('add column with foreign key', '$table->foreignId(x)->constrained()', (db) => alter(db).addColumn('editor_id', 'integer', (c) => c.references('users.id')))
await check('rename column', '$table->renameColumn()', (db) => alter(db).renameColumn('notes', 'remarks'))
await check('drop plain column', '$table->dropColumn()', (db) => alter(db).dropColumn('notes'))
await check('drop indexed column', '$table->dropColumn()', (db) => alter(db).dropColumn('views'))
await check('drop UNIQUE column', '$table->dropColumn()', (db) => alter(db).dropColumn('slug'))
await check('drop foreign key column', '$table->dropColumn()', (db) => alter(db).dropColumn('author_id'))
await check('change column type', '$table->text(x)->change()', (db) => alter(db).alterColumn('title', (c) => c.setDataType('text')))
await check('make column NOT NULL', '->nullable(false)->change()', (db) => alter(db).alterColumn('views', (c) => c.setNotNull()))
await check('make column nullable', '->nullable()->change()', (db) => alter(db).alterColumn('title', (c) => c.dropNotNull()))
await check('set column default', '->default(0)->change()', (db) => alter(db).alterColumn('views', (c) => c.setDefault(0)))
await check('add foreign key to existing column', '$table->foreign(x)->references()', (db) => alter(db).addForeignKeyConstraint('posts_author_fk', ['author_id'], 'users', ['id']))
await check('drop unique constraint', '$table->dropUnique()', (db) => alter(db).dropConstraint('posts_slug_key'))
await check('rename table', 'Schema::rename()', (db) => alter(db).renameTo('articles'))
await check('add index', '$table->index(x)', (db) => db.schema.createIndex('posts_title_index').on('posts').column('title'))
await check('drop index', '$table->dropIndex()', (db) => db.schema.dropIndex('posts_views_index'))

// ---------- The fix: rebuild the table (what Laravel does on SQLite) ----------
// Goal: change "title" from varchar(100) NOT NULL to text NULL, and drop the indexed "views" column.
let rebuild
{
  const { db, sqlite } = await freshDb()
  try {
    sqlite.pragma('foreign_keys = OFF') // must be outside the transaction
    await db.transaction().execute(async (trx) => {
      await trx.schema
        .createTable('__new_posts')
        .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
        .addColumn('title', 'text') // changed: type + nullable
        .addColumn('slug', 'text', (c) => c.unique())
        .addColumn('author_id', 'integer', (c) => c.references('users.id'))
        .addColumn('notes', 'text')
        .execute()
      await sql`insert into __new_posts (id, title, slug, author_id, notes) select id, title, slug, author_id, notes from posts`.execute(trx)
      await trx.schema.dropTable('posts').execute()
      await trx.schema.alterTable('__new_posts').renameTo('posts').execute()
    })
    const fkProblems = sqlite.pragma('foreign_key_check')
    sqlite.pragma('foreign_keys = ON')
    const row = sqlite.prepare('select * from posts').get()
    const cols = sqlite.prepare("select name, type, \"notnull\" from pragma_table_info('posts')").all()
    rebuild = { ok: fkProblems.length === 0 && row.title === 'Hello', row, cols, fkProblems }
  } catch (e) {
    rebuild = { ok: false, error: e.message }
  }
  await db.destroy()
}

// ---------- Report ----------
console.log(`SQLite ${new Database(':memory:').prepare('select sqlite_version() v').get().v}\n`)
for (const r of results) {
  console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name.padEnd(36)} ${r.laravelMethod}`)
  if (!r.ok) console.log(`        sql:   ${r.sqlText}\n        error: ${r.error}`)
}
console.log(`\nTable rebuild (change type + nullable, drop indexed column): ${rebuild.ok ? 'OK' : 'FAIL'}`)
console.log(JSON.stringify(rebuild, null, 2))
