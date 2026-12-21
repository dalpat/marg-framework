/**
 * Route model binding, without a database: what the route files record (`.bindBy()`,
 * `.withoutScopedBindings()`), the plan Marg makes at start-up (which parameters bind, how a nested
 * model is checked, the mistakes that stop start-up), `route()` with models, and where in the
 * middleware list the models load. route-binding-app.test.ts runs it in a real app.
 */
import { join } from 'node:path'
import type { Type } from '@nestjs/common'
import { describe, expect, test } from 'vitest'
import { checkControllerParameters } from '../src/core/controller-parameters.js'
import type { MethodParameter } from '../src/core/injection.js'
import { bindingPosition, planRouteBindings } from '../src/core/route-bindings.js'
import { listRoutes } from '../src/core/route-list.js'
import { startApp } from '../src/core/start-app.js'
import { Controller, type Next, type Request, Route, Throttle } from '../src/http/index.js'
import type { MiddlewareUse } from '../src/http/middleware.js'
import { toMiddlewareUses } from '../src/http/middleware.js'
import { collectRoutes, type RouteDefinition } from '../src/http/route.js'
import { boundModel, startBinding } from '../src/http/route-models.js'
import { NamedRoutes } from '../src/http/route-url.js'
import { Model } from '../src/orm/index.js'

class Comment extends Model<'comments'> {}

class Post extends Model<'posts'> {
  comments() {
    return this.hasMany(Comment)
  }

  user() {
    return this.belongsTo(User)
  }
}

class Tag extends Model<'tags'> {
  static override routeKey = 'name'
}

class Profile extends Model<'profiles'> {
  user() {
    return this.belongsTo(User)
  }
}

class User extends Model<'users'> {}

/** Like Comment, with the belongsTo that names its post. */
class Reply extends Model<'comments'> {
  post() {
    return this.belongsTo(Post)
  }
}

class BlogController extends Controller {
  index() {}
  show() {}
  update() {}
}

class EnsureX {
  handle(_request: Request, next: Next) {
    return next()
  }
}

/** Method parameters as Marg reads them from the source, by method name. */
function parameters(byMethod: Record<string, [name: string, type: unknown][]>) {
  return async (_target: Type, method: string): Promise<MethodParameter[]> =>
    (byMethod[method] ?? []).map(([name, type]) => ({
      name,
      optional: false,
      type: type as Type,
      needs: undefined,
      where: `src/http/controllers/BlogController.ts: BlogController.${method}`,
    }))
}

describe('route files record it', () => {
  test('.bindBy() and .withoutScopedBindings() on a route and on a resource', async () => {
    const routes = await collectRoutes(async () => {
      Route.get('/posts/:post', [BlogController, 'show']).bindBy({ post: 'title' })
      Route.get('/posts/:post/comments/:comment', [BlogController, 'show']).withoutScopedBindings()
      Route.apiResource('/articles.comments', BlogController)
        .parameters({ articles: 'post' })
        .bindBy({ post: 'title' })
        .withoutScopedBindings()
    })
    expect(routes.map((route) => [route.path, route.bindBy, route.scopeBindings])).toEqual([
      ['/posts/:post', { post: 'title' }, undefined],
      ['/posts/:post/comments/:comment', undefined, false],
      ['/articles/:post/comments', { post: 'title' }, false],
      ['/articles/:post/comments/:comment', { post: 'title' }, false],
      ['/articles/:post/comments/:comment', { post: 'title' }, false],
      ['/articles/:post/comments/:comment', { post: 'title' }, false],
    ])
  })

  test('.bindBy() names a parameter of the path and a column', async () => {
    await expect(
      collectRoutes(async () => {
        Route.get('/posts/:post', [BlogController, 'show']).bindBy({ pots: 'title' } as never)
      }),
    ).rejects.toThrow("Route.get('/posts/:post').bindBy(): the path has no :pots. It has: post.")
    await expect(
      collectRoutes(async () => {
        Route.get('/posts/:post', [BlogController, 'show']).bindBy({ post: 'a b' } as never)
      }),
    ).rejects.toThrow('"a b" for :post is not a column name.')
    await expect(
      collectRoutes(async () => {
        Route.apiResource('/posts', BlogController).bindBy({ article: 'title' } as never)
      }),
    ).rejects.toThrow(
      "Route.apiResource('/posts', BlogController).bindBy(): the path has no :article. It has: post.",
    )
  })
})

describe('the plan made at start-up', () => {
  const plan = async (
    write: () => void,
    byMethod: Record<string, [name: string, type: unknown][]>,
  ) => planRouteBindings(await collectRoutes(async () => write()), parameters(byMethod))

  test('a model-typed parameter named like a route parameter binds; routeKey and .bindBy() pick the column', async () => {
    const { routes, problems } = await plan(
      () => {
        Route.get('/posts/:post', [BlogController, 'show'])
        Route.get('/tags/:tag', [BlogController, 'index'])
        Route.put('/titles/:post', [BlogController, 'update']).bindBy({ post: 'title' })
      },
      {
        show: [['post', Post]],
        index: [['tag', Tag]],
        update: [
          ['post', Post],
          ['other', Comment],
        ],
      },
    )
    expect(problems).toEqual([])
    expect(
      routes.map(({ route, bindings }) => [
        route.path,
        bindings.map((binding) => `${binding.parameter}: ${binding.model.name}.${binding.column}`),
      ]),
    ).toEqual([
      ['/posts/:post', ['post: Post.id']],
      ['/tags/:tag', ['tag: Tag.name']],
      // `other` has no route parameter: checkControllerParameters stops start-up for it.
      ['/titles/:post', ['post: Post.title']],
    ])
  })

  test('nested: through the parent’s hasMany, else the child’s belongsTo; no relation stops start-up', async () => {
    const { routes, problems } = await plan(
      () => {
        Route.get('/posts/:post/comments/:comment', [BlogController, 'show'])
        Route.get('/users/:user/profiles/:profile', [BlogController, 'index'])
        Route.get('/posts/:post/tags/:tag', [BlogController, 'update'])
        Route.get('/any/posts/:post/tags/:tag', [BlogController, 'update']).withoutScopedBindings()
      },
      {
        show: [
          ['comment', Comment],
          ['post', Post],
        ],
        index: [
          ['user', User],
          ['profile', Profile],
        ],
        update: [
          ['post', Post],
          ['tag', Tag],
        ],
      },
    )
    // In path order, the parent first.
    expect(routes[0]?.bindings.map((binding) => [binding.parameter, binding.parent])).toEqual([
      ['post', undefined],
      ['comment', { parameter: 'post', via: 'parent', relation: 'comments' }],
    ])
    expect(routes[1]?.bindings[1]?.parent).toEqual({
      parameter: 'user',
      via: 'child',
      foreignKey: 'userId',
      ownerKey: 'id',
    })
    expect(routes.map((route) => route.route.path)).toEqual([
      '/posts/:post/comments/:comment',
      '/users/:user/profiles/:profile',
      '/posts/:post/tags/:tag',
      '/any/posts/:post/tags/:tag',
    ])
    expect(routes[3]?.bindings.map((binding) => binding.parent)).toEqual([undefined, undefined])
    expect(problems).toEqual([
      'BlogController.update (GET /posts/:post/tags/:tag, routes/api.ts) binds a Post to :post ' +
        'and a Tag to :tag, so Marg checks that the tag belongs to the post, but no relation ' +
        'links them. Add `tags() { return this.hasMany(Tag) }` to Post (or ' +
        '`post() { return this.belongsTo(Post) }` to Tag), or turn the check off: ' +
        '.withoutScopedBindings() on the route.',
    ])
  })

  test('every path parameter before a bound model scopes it, taken or not (found through the belongsTo)', async () => {
    const { routes, problems } = await plan(
      () => {
        Route.get('/posts/:post/replies/:reply', [BlogController, 'show'])
        Route.get('/users/:user/posts/:post/replies/:reply', [BlogController, 'index'])
        Route.get('/posts/:post/comments/:comment', [BlogController, 'update'])
      },
      {
        show: [['reply', Reply]],
        index: [
          ['user', User],
          ['reply', Reply],
        ],
        update: [['comment', Comment]],
      },
    )
    const shape = (index: number) =>
      routes[index]?.bindings.map((binding) => [
        binding.parameter,
        binding.model.name,
        binding.index,
        binding.parent?.parameter,
      ])
    // The post is loaded (and checked) though the method does not take it.
    expect(shape(0)).toEqual([
      ['post', 'Post', -1, undefined],
      ['reply', 'Reply', 0, 'post'],
    ])
    // The reply is checked against the post, and the post against the user: never skipped.
    expect(shape(1)).toEqual([
      ['user', 'User', 0, undefined],
      ['post', 'Post', -1, 'user'],
      ['reply', 'Reply', 1, 'post'],
    ])
    expect(problems).toEqual([
      'BlogController.update (GET /posts/:post/comments/:comment, routes/api.ts) binds a Comment ' +
        'to :comment, so Marg checks that it belongs to the :post before it. The method takes no ' +
        'model for :post, and Comment has no post() belongsTo to find it. Add ' +
        '`post() { return this.belongsTo(Post) }` to Comment (or take `post: Post` in the method), ' +
        'or turn the check off: .withoutScopedBindings() on the route.',
    ])
  })

  test('a nested resource whose index or store does not take the parent: a warning', async () => {
    class ReplyController extends Controller {
      index() {}
      store() {}
      show() {}
    }
    const routes = await collectRoutes(async () => {
      Route.apiResource('/posts.replies', ReplyController)
      // Not a resource: what it lists is up to it.
      Route.get('/all/posts/:post/replies', [ReplyController, 'index'])
    })
    const { warnings, problems } = await planRouteBindings(routes, async (_target, method) =>
      (
        ({
          index: [],
          store: [],
          show: [['reply', Reply]],
        }) as Record<string, [string, unknown][]>
      )[method]?.map(([name, type]) => ({
        name,
        optional: false,
        type: type as Type,
        needs: undefined,
        where: method,
      })),
    )
    expect(problems).toEqual([])
    const warning = (action: string, method: string, path: string) =>
      `ReplyController.${action} (${method} ${path}, routes/api.ts): a nested resource's ` +
      `${action}() does not take the post, so it is not scoped to it (and a missing post is ` +
      'no 404). Take `post: Post` and use its relation, or make the controller with ' +
      '`--parent=Post`. Ignore this if it should see them all.'
    expect(warnings).toEqual([
      warning('index', 'GET', '/posts/:post/replies'),
      warning('store', 'POST', '/posts/:post/replies'),
    ])
    // Taking the post: no warning.
    const taken = await planRouteBindings(
      await collectRoutes(async () => {
        Route.apiResource('/posts.replies', ReplyController).only(['index'])
      }),
      parameters({ index: [['post', Post]] }),
    )
    expect(taken.warnings).toEqual([])
  })

  test('.bindBy() for a parameter that binds no model stops start-up', async () => {
    const { problems } = await plan(
      () => {
        Route.get('/plain/:post', [BlogController, 'show']).bindBy({ post: 'title' })
        // A resource: index has no :post, show binds it: fine.
        Route.apiResource('/posts', BlogController)
          .only(['index', 'show'])
          .bindBy({ post: 'title' })
      },
      { show: [], index: [] },
    )
    expect(problems).toEqual([
      "BlogController.show (GET /plain/:post, routes/api.ts): .bindBy({ post: 'title' }), but " +
        'BlogController.show() takes no model for :post, so nothing is looked up by it. Take the ' +
        'model, like `post: Post`, or remove it from .bindBy().',
      "BlogController.index (GET /posts, routes/api.ts): .bindBy({ post: 'title' }), but " +
        'BlogController.index() takes no model for :post, so nothing is looked up by it. Take the ' +
        'model, like `post: Post`, or remove it from .bindBy().',
    ])
  })
})

describe('in a real start-up', () => {
  test('binding mistakes stop start-up, in one list', async () => {
    const folder = join(import.meta.dirname, 'fixtures/binding-mistakes-app')
    const error = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false }).catch(
      (caught: unknown) => caught,
    )
    expect((error as Error).message).toBe(
      [
        'The app cannot start: route model binding has 2 problems.',
        '  - TagController.show (GET /api/posts/:post/tags/:tag, routes/api.ts) binds a Post to ' +
          ':post and a Tag to :tag, so Marg checks that the tag belongs to the post, but no ' +
          'relation links them. Add `tags() { return this.hasMany(Tag) }` to Post (or ' +
          '`post() { return this.belongsTo(Post) }` to Tag), or turn the check off: ' +
          '.withoutScopedBindings() on the route.',
        "  - TagController.plain (GET /api/plain/:post, routes/api.ts): .bindBy({ post: 'title' }), " +
          'but TagController.plain() takes no model for :post, so nothing is looked up by it. ' +
          'Take the model, like `post: Post`, or remove it from .bindBy().',
      ].join('\n'),
    )
  })
})

describe('where the models load in the middleware list', () => {
  const at = (...entries: unknown[]) =>
    bindingPosition(toMiddlewareUses(entries, 'test') as readonly MiddlewareUse[])

  test('right after the last auth, guest or Throttle; first when there is none', () => {
    expect(at()).toBe(0)
    expect(at(EnsureX)).toBe(0)
    expect(at('auth')).toBe(1)
    expect(at(EnsureX, 'auth', EnsureX)).toBe(2)
    expect(at(Throttle.perMinute(60), EnsureX, 'auth', Throttle.perDay(10), EnsureX)).toBe(4)
  })

  test('reading a model before it loads, or one the route does not bind: a clear error', () => {
    const request = {}
    expect(() => boundModel(request, 'post', "routeModel(request, 'post')")).toThrow(
      "routeModel(request, 'post'): this route binds no models.",
    )
    const state = startBinding(request, ['post'], 'PostController.show (GET /api/posts/:post)')
    expect(() => boundModel(request, 'comment', 'X')).toThrow(
      'X: PostController.show (GET /api/posts/:post) binds no model to :comment. It binds: post. ' +
        'Take it in the controller method, like `comment: Comment`, so Marg loads it.',
    )
    expect(() => boundModel(request, 'post', 'X')).toThrow(
      'X: the models of PostController.show (GET /api/posts/:post) are not loaded yet. Marg loads ' +
        "them right after the route's 'auth', 'guest' and Throttle middleware: list this " +
        'middleware after those.',
    )
    const post = new Post()
    state.models.set('post', post)
    state.bound = true
    expect(boundModel(request, 'post', 'X')).toBe(post)
  })
})

describe('route() with a model', () => {
  const definition = (path: string, name: string, extra: Partial<RouteDefinition> = {}) => ({
    method: 'GET' as const,
    path,
    controller: BlogController,
    action: 'show',
    middleware: [],
    name,
    ...extra,
  })
  const named = new NamedRoutes([
    definition('/api/posts/:post', 'posts.show'),
    definition('/api/by-title/:post', 'posts.byTitle', { bindBy: { post: 'title' } }),
    definition('/api/tags/:tag', 'tags.show'),
  ])
  const url = (name: string, parameters: Record<string, unknown>) =>
    named.url(name, parameters, { absolute: false }, '')
  const post = Object.assign(new Post(), { id: 7, title: 'Hello world' })

  test('its route key: id, the model’s routeKey, or the route’s .bindBy() column', () => {
    expect(url('posts.show', { post })).toBe('/api/posts/7')
    expect(url('posts.byTitle', { post })).toBe('/api/by-title/Hello%20world')
    expect(url('tags.show', { tag: Object.assign(new Tag(), { id: 3, name: 'php' }) })).toBe(
      '/api/tags/php',
    )
  })

  test("a bare model when the route has one parameter, like Laravel’s route('posts.show', $post)", () => {
    expect(named.url('posts.show', post as never, { absolute: false }, '')).toBe('/api/posts/7')
    expect(named.url('posts.byTitle', post as never, { absolute: false }, '')).toBe(
      '/api/by-title/Hello%20world',
    )
    const twoParameters = new NamedRoutes([
      definition('/api/posts/:post/comments/:comment', 'comments.show'),
    ])
    expect(() =>
      twoParameters.url('comments.show', post as never, { absolute: false }, ''),
    ).toThrow(
      "route('comments.show'): a bare model fits a route with one parameter; this one has post, " +
        "comment. Pass them by name: route('comments.show', { post: …, comment: … }).",
    )
  })

  test('a model of another class, an unsaved model and other objects are refused', () => {
    named.useBindings(new Map([['posts.show', new Map([['post', Post]])]]))
    expect(() => url('posts.show', { post: Object.assign(new Comment(), { id: 1 }) })).toThrow(
      "route('posts.show'): the parameter post is a Comment, but the route binds a Post to :post. Pass a Post.",
    )
    expect(() => url('posts.show', { post: new Post() })).toThrow(
      "route('posts.show'): the Post for post has no id (it was never saved).",
    )
    expect(() => url('posts.show', { post: { id: 7 } })).toThrow(
      "route('posts.show'): the parameter post is an object. Pass text, a number or a model, like post.id.",
    )
    expect(() => url('posts.show', { post: 7, extra: post })).toThrow(
      "route('posts.show'): the query value extra is an object.",
    )
  })
})

describe('a model-typed parameter the route has no parameter for', () => {
  class Thread extends Model<'posts'> {}
  class ThreadController extends Controller {
    show() {}
    other() {}
  }
  const check = async (action: string, parameters: [string, unknown][]) => {
    const routes = await collectRoutes(async () => {
      Route.get('/threads/:thread/replies/:reply', [ThreadController, action as 'show'])
    })
    const { problems } = await checkControllerParameters(routes, {
      methodParameters: async () =>
        parameters.map(([name, type]) => ({
          name,
          optional: false,
          type: type as Type,
          needs: { kind: 'class', text: (type as { name: string }).name },
          where: `src/http/controllers/ThreadController.ts: ThreadController.${action}`,
        })),
      loadPackageClass: async () => undefined,
    })
    return problems
  }

  test('the suggestion is the parameter named like the model, not the last one', async () => {
    expect(await check('show', [['item', Thread]])).toEqual([
      "src/http/controllers/ThreadController.ts: ThreadController.show, parameter 'item': " +
        '`Thread` is a model, so Marg binds it from the route parameter of the same name, but ' +
        'the route GET /threads/:thread/replies/:reply has no :item. It has: thread, reply. ' +
        'Name the parameter `thread: Thread`, or rename the route parameter to :item.',
    ])
  })

  test('_thread (kept for an unused-parameter warning): name it thread, or leave it out', async () => {
    expect(await check('other', [['_thread', Thread]])).toEqual([
      "src/http/controllers/ThreadController.ts: ThreadController.other, parameter '_thread': " +
        '`Thread` is a model, so Marg binds it from the route parameter of the same name, but ' +
        'the route GET /threads/:thread/replies/:reply has no :_thread (the _ is part of the ' +
        'name). Name it `thread: Thread`, or leave it out: Marg checks :thread on a nested ' +
        'route anyway.',
    ])
  })
})

describe('marg route:list', () => {
  test('shows what each route binds, the column, and routes whose check is off', async () => {
    const appFolder = join(import.meta.dirname, 'fixtures/binding-app')
    const routes = await listRoutes({ directory: appFolder, extension: '.ts' })
    const find = (method: string, path: string) =>
      routes.find((route) => route.method === method && route.path === path)
    expect(find('GET', '/api/by-title/:post')?.bindings).toEqual([
      { parameter: 'post', model: 'Post', column: 'title' },
    ])
    // The post is loaded (and checked) though show() takes only the comment.
    expect(find('GET', '/api/child/posts/:post/comments/:comment')?.bindings).toEqual([
      { parameter: 'post', model: 'Post', column: 'id' },
      { parameter: 'comment', model: 'Comment', column: 'id' },
    ])
    expect(find('GET', '/api/any/posts/:post/comments/:comment')?.scopedBindings).toBe(false)
    expect(find('GET', '/api/posts/:post/comments/:comment')?.scopedBindings).toBeUndefined()
    expect(find('GET', '/api/posts')?.bindings).toBeUndefined()
    expect(find('GET', '/api/nest/posts/:post')?.bindings).toBeUndefined()
  })
})
