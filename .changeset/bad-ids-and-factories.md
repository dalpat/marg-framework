---
"marg": patch
---

- **`/posts/abc` is a 404 on PostgreSQL too.** `find()` and `findOrFail()` with an id that is not a
  whole number (`Number('abc')`, `1.5`, `99999999999999999999`) answered 500 on PostgreSQL. Now they
  find nothing, without a query, on every database. This fixes the controllers `make:controller`
  writes.
- **`User.factory()` works in app code.** A model that imports only `marg/auth` (like the starter's
  `User`) got `undefined` from `factory()` outside tests and seeders. Now every model has it.
