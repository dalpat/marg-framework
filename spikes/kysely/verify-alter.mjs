import Database from 'better-sqlite3'
const base = `create table users (id integer primary key autoincrement, name text);
create table posts (id integer primary key autoincrement, title varchar(100) not null, slug text unique, views integer, author_id integer references users(id), notes text);
insert into users (name) values ('Ana'); insert into posts (title, slug, views, author_id, notes) values ('Hello','hello',null,1,'n');`
for (const stmt of [
  'alter table "posts" alter column "views" set not null',
  'alter table "posts" alter column "title" drop not null',
  'alter table "posts" drop column "author_id"',
]) {
  const d = new Database(':memory:'); d.pragma('foreign_keys = ON'); d.exec(base)
  try { d.exec(stmt); console.log('OK  ', stmt) } catch (e) { console.log('FAIL', stmt, '->', e.message); continue }
  console.log('     schema:', d.prepare("select sql from sqlite_master where name='posts'").get().sql)
  try { d.exec("insert into posts (title, views) values (null, null)"); console.log('     insert null title+views: accepted') } catch (e) { console.log('     insert null title+views: rejected ->', e.message) }
}
