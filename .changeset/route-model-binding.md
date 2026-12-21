---
"marg": patch
---

Upgrading from 0.2: see docs/guide/upgrading.md.

- **Route model binding:** a controller parameter typed with a model and named like a route
  parameter gets the model: `show(post: Post)` on `/posts/:post`. No row, or a value no row can
  have (`/posts/abc`, `/posts/1.5`, a number too big): 404 `No Post found.`, with no query (so
  PostgreSQL never answers 500). Each model loads once per request, right after the route's
  `auth`, `guest` and Throttle middleware, so a guest gets 401 before any lookup.
- **Another column:** `static override routeKey = 'slug'` on the model, or `.bindBy({ post: 'slug' })`
  on a route or resource (typed from `routes/types.ts`).
- **Nested routes are always checked:** on `/posts/:post/comments/:comment` the comment must
  belong to the post, else 404, also when the method takes only the comment (the post is loaded
  through `Comment.post()`, and readable with `this.route('post')`). Each model is checked against
  the path parameter right before it, all the way up. No relation stops start-up;
  `.withoutScopedBindings()` turns the check off.
- **`this.route('post')`** in request classes and **`routeModel(request, 'post')`** (from
  `marg/http`) in middleware give the bound model, typed.
- **`route('posts.show', { post })`** takes a model of the class the route binds and uses its
  route key (or the route's `.bindBy()` column); `route('posts.show', post)` too, for a route
  with one parameter. Other objects are still refused.
- A model-typed parameter with no route parameter of its name (`show(item: Post)` on
  `/posts/:post`) stops start-up and `marg build`, naming the route and the parameters it has.
- `routes/types.ts` also lists the models route parameters bind (`marg serve` and
  `marg route:types` write them).
- Generators: `make:model --all`, `-c --api` and `make:controller --model` write
  `show(post: Post)`, and requests with `this.inspect(…)`, so update and delete give the policy's
  own message. The make output ends with "Then run `marg route:types`".
- **`table.uuid('uuid')`:** `uuid` on PostgreSQL, `char(36)` on MySQL, text on SQLite; a string
  in `database/types.ts`. A schema method that does not exist names the migration file.
- Laravel's `{name}` in a route path stops the route file ("write :name, not {name}").
- `marg route:list` shows bound parameters (`:post(slug)`) and `not scoped`; `--json` has
  `bindings` and `scopedBindings`.
- `marg build` runs Marg's own route, parameter and binding checks first, before the
  `routes/types.ts` check and the TypeScript compiler. `marg route:types` reports a binding
  mistake instead of leaving the binding out.
- `marg serve` restarts the app once per save, also when one save starts two compiles while
  `route:types` runs.
- **`--parent=Post`** on `make:model` (with `--api`/`--all`) and `make:controller --model`: a nested
  controller whose `index` and `store` go through `post.comments()`, the `post_id` column, both
  relations, and the nested route line. Start-up warns when a nested resource's `index` or
  `store` does not take the parent.
- `marg build` stops when its start-up checks can't run, instead of skipping them.
