/**
 * Named routes and resource routes, as route files collect them: `.name()`, group names,
 * `Route.resource()` and `Route.apiResource()` (only the methods the controller has, `only`,
 * `except`, middleware, groups, nesting, `shallow()`, `parameters()`), duplicate names, and the
 * one case where a controller method takes two HTTP methods (PUT and PATCH to `update`).
 * routes-app.test.ts runs them in a real app; named-routes-types.test.ts checks the types.
 */
import { Param } from '@nestjs/common'
import { describe, expect, test } from 'vitest'
import { applyRoutesToControllers } from '../src/core/nest-routes.js'
import { routeConflicts } from '../src/core/route-conflicts.js'
import { TrustedHosts } from '../src/core/trusted-hosts.js'
import { Controller, type Next, type Request, Route } from '../src/http/index.js'
import { collectRoutes, type RouteDefinition } from '../src/http/route.js'
import { NamedRoutes } from '../src/http/route-url.js'
import { plural, singular } from '../src/orm/naming.js'

class PostController extends Controller {
  index() {}
  create() {}
  store() {}
  show() {}
  edit() {}
  update() {}
  destroy() {}
  publish() {}
}

/** Only some of the standard methods. */
class PhotoController extends Controller {
  index() {}
  show() {}
  helper() {}
}

class EnsureX {
  handle(_request: Request, next: Next) {
    return next()
  }
}

/** `METHOD path name action`, one line per route. */
const lines = (routes: readonly RouteDefinition[]) =>
  routes.map(
    (route) =>
      `${route.method} ${route.path} ${route.name ?? '-'} ${route.controller.name}.${route.action}`,
  )

describe('names', () => {
  test('.name() names a route; a group puts its name in front, exactly as written; groups nest', async () => {
    const routes = await collectRoutes(async () => {
      Route.get('/posts', [PostController, 'index']).name('posts.index')
      Route.get('/posts/:post', [PostController, 'show']).middleware('auth').name('posts.show')
      Route.get('/plain', [PostController, 'index'])
      Route.group({ prefix: '/admin', name: 'admin.' }, () => {
        Route.get('/posts', [PostController, 'index']).name('posts')
        Route.group({ name: 'reports-' }, () => {
          Route.get('/reports', [PostController, 'index']).name('daily')
        })
        Route.group({ prefix: '/x' }, () => {
          Route.get('/y', [PostController, 'index']).name('y')
        })
      })
    })

    expect(lines(routes)).toEqual([
      'GET /posts posts.index PostController.index',
      'GET /posts/:post posts.show PostController.show',
      'GET /plain - PostController.index',
      'GET /admin/posts admin.posts PostController.index',
      'GET /admin/reports admin.reports-daily PostController.index',
      'GET /admin/x/y admin.y PostController.index',
    ])
    expect(routes[1]?.middleware).toEqual(['auth'])
  })

  test('a name must not be empty', async () => {
    await expect(
      collectRoutes(async () => {
        Route.get('/posts', [PostController, 'index']).name('')
      }),
    ).rejects.toThrow("Route.get('/posts').name(''): a route name can't be empty.")
  })

  test('two routes with one name stop start-up; the error names both routes', () => {
    const routes: RouteDefinition[] = [
      route('GET', '/api/posts/:post', 'posts.show', 'show', 'api'),
      route('GET', '/posts/:post', 'posts.show', 'index', 'web'),
    ]
    expect(() => new NamedRoutes(routes)).toThrow(
      "Two routes are named 'posts.show': GET /api/posts/:post (PostController.show, routes/api.ts) " +
        'and GET /posts/:post (PostController.index, routes/web.ts). Give each route its own name.',
    )
  })

  test('PUT and PATCH to the same method may share a name (a resource’s update)', () => {
    const named = new NamedRoutes([
      route('PUT', '/api/posts/:post', 'posts.update', 'update', 'api'),
      route('PATCH', '/api/posts/:post', 'posts.update', 'update', 'api'),
    ])
    expect(named.list().map((one) => one.name)).toEqual(['posts.update'])
  })
})

describe('route() URLs', () => {
  const named = new NamedRoutes([
    route('GET', '/api/posts', 'posts.index', 'index', 'api'),
    route('GET', '/api/posts/:post', 'posts.show', 'show', 'api'),
    route('GET', '/api/posts/:post/comments/:comment', 'comments.show', 'show', 'api'),
    route('GET', '/files{/:folder}', 'files', 'index', 'web'),
    route('GET', '/', 'home', 'index', 'web'),
  ])
  const origin = 'https://example.com'

  test('absolute by default; parameters go into the path; extra ones become the query string', () => {
    expect(named.url('posts.index', {}, {}, origin)).toBe('https://example.com/api/posts')
    expect(named.url('posts.show', { post: 1 }, {}, origin)).toBe('https://example.com/api/posts/1')
    expect(named.url('comments.show', { post: 'a b', comment: 7 }, {}, origin)).toBe(
      'https://example.com/api/posts/a%20b/comments/7',
    )
    expect(
      named.url(
        'posts.show',
        { post: 1, page: 2, q: 'a&b', tags: ['x', 'y'], draft: true, old: false, gone: null },
        {},
        origin,
      ),
    ).toBe('https://example.com/api/posts/1?page=2&q=a%26b&tags=x&tags=y&draft=1&old=0')
    expect(named.url('home', {}, {}, origin)).toBe('https://example.com/')
  })

  test('{ absolute: false } gives the path only', () => {
    expect(named.url('posts.show', { post: 1, page: 2 }, { absolute: false }, origin)).toBe(
      '/api/posts/1?page=2',
    )
  })

  test('optional parts ({/:folder}) are left out without their parameter', () => {
    expect(named.url('files', {}, { absolute: false }, origin)).toBe('/files')
    expect(named.url('files', { folder: 'docs' }, { absolute: false }, origin)).toBe('/files/docs')
  })

  test('an unknown name, or a missing parameter, is a clear error', () => {
    expect(() => named.url('posts.shw', {}, {}, origin)).toThrow(
      "route('posts.shw'): no route has this name. Did you mean 'posts.show'? " +
        'Name a route with .name() in routes/api.ts or routes/web.ts; `marg route:list` shows the names ' +
        '(and `marg route:types` puts them in routes/types.ts, for the editor).',
    )
    expect(() => named.url('nothing.like.it', {}, {}, origin)).toThrow(
      "route('nothing.like.it'): no route has this name. Name a route",
    )
    expect(() => named.url('comments.show', { post: 1 }, {}, origin)).toThrow(
      "route('comments.show') needs the parameter comment (/api/posts/:post/comments/:comment). " +
        "Pass it: route('comments.show', { post: …, comment: … }).",
    )
    expect(() => named.url('posts.show', { post: '' }, {}, origin)).toThrow(
      "route('posts.show') needs the parameter post (/api/posts/:post).",
    )
  })
})

describe('resources', () => {
  test('Route.resource(): the seven standard routes, Laravel’s paths and names', async () => {
    const routes = await collectRoutes(async () => {
      Route.resource('/posts', PostController)
    })
    expect(lines(routes)).toEqual([
      'GET /posts posts.index PostController.index',
      'GET /posts/create posts.create PostController.create',
      'POST /posts posts.store PostController.store',
      'GET /posts/:post posts.show PostController.show',
      'GET /posts/:post/edit posts.edit PostController.edit',
      'PUT /posts/:post posts.update PostController.update',
      'PATCH /posts/:post posts.update PostController.update',
      'DELETE /posts/:post posts.destroy PostController.destroy',
    ])
  })

  test('only the standard methods the controller has; apiResource() leaves out create and edit', async () => {
    const routes = await collectRoutes(async () => {
      Route.resource('/photos', PhotoController)
      Route.apiResource('/articles', PostController)
    })
    expect(lines(routes)).toEqual([
      'GET /photos photos.index PhotoController.index',
      'GET /photos/:photo photos.show PhotoController.show',
      'GET /articles articles.index PostController.index',
      'POST /articles articles.store PostController.store',
      'GET /articles/:article articles.show PostController.show',
      'PUT /articles/:article articles.update PostController.update',
      'PATCH /articles/:article articles.update PostController.update',
      'DELETE /articles/:article articles.destroy PostController.destroy',
    ])
  })

  test('.only() and .except()', async () => {
    const routes = await collectRoutes(async () => {
      Route.apiResource('/posts', PostController).only(['index', 'show'])
      Route.resource('/drafts', PostController).except(['create', 'edit', 'destroy', 'update'])
    })
    expect(lines(routes)).toEqual([
      'GET /posts posts.index PostController.index',
      'GET /posts/:post posts.show PostController.show',
      'GET /drafts drafts.index PostController.index',
      'POST /drafts drafts.store PostController.store',
      'GET /drafts/:draft drafts.show PostController.show',
    ])
  })

  test('.only() with a method the resource can’t have is an error', async () => {
    await expect(
      collectRoutes(async () => {
        // @ts-expect-error apiResource() has no create route
        Route.apiResource('/posts', PostController).only(['create'])
      }),
    ).rejects.toThrow(
      "Route.apiResource('/posts', PostController).only(): 'create' is not one of its methods. " +
        'Use: index, store, show, update, destroy.',
    )
    await expect(
      collectRoutes(async () => {
        // @ts-expect-error PhotoController has no store()
        Route.resource('/photos', PhotoController).except(['store'])
      }),
    ).rejects.toThrow(
      "Route.resource('/photos', PhotoController).except(): 'store' is not one of its methods. " +
        'Use: index, show.',
    )
  })

  test('.middleware() applies to every route; groups give prefix, name and middleware', async () => {
    const routes = await collectRoutes(async () => {
      Route.group({ prefix: '/admin', name: 'admin.', middleware: ['auth'] }, () => {
        Route.apiResource('/posts', PostController).only(['index', 'update']).middleware(EnsureX)
      })
    })
    expect(lines(routes)).toEqual([
      'GET /admin/posts admin.posts.index PostController.index',
      'PUT /admin/posts/:post admin.posts.update PostController.update',
      'PATCH /admin/posts/:post admin.posts.update PostController.update',
    ])
    for (const one of routes) expect(one.middleware).toEqual(['auth', EnsureX])
  })

  test('a path before the resource name is a plain prefix (Laravel: admin/photos)', async () => {
    const routes = await collectRoutes(async () => {
      Route.apiResource('/admin/blog-posts', PostController).only(['show'])
    })
    expect(lines(routes)).toEqual([
      'GET /admin/blog-posts/:blogPost blog-posts.show PostController.show',
    ])
  })

  test('nested: /posts.comments; .shallow(); .parameters()', async () => {
    const nested = await collectRoutes(async () => {
      Route.apiResource('/posts.comments', PostController)
    })
    expect(lines(nested)).toEqual([
      'GET /posts/:post/comments posts.comments.index PostController.index',
      'POST /posts/:post/comments posts.comments.store PostController.store',
      'GET /posts/:post/comments/:comment posts.comments.show PostController.show',
      'PUT /posts/:post/comments/:comment posts.comments.update PostController.update',
      'PATCH /posts/:post/comments/:comment posts.comments.update PostController.update',
      'DELETE /posts/:post/comments/:comment posts.comments.destroy PostController.destroy',
    ])

    const shallow = await collectRoutes(async () => {
      Route.resource('/posts.comments', PostController).shallow()
    })
    expect(lines(shallow)).toEqual([
      'GET /posts/:post/comments posts.comments.index PostController.index',
      'GET /posts/:post/comments/create posts.comments.create PostController.create',
      'POST /posts/:post/comments posts.comments.store PostController.store',
      'GET /comments/:comment comments.show PostController.show',
      'GET /comments/:comment/edit comments.edit PostController.edit',
      'PUT /comments/:comment comments.update PostController.update',
      'PATCH /comments/:comment comments.update PostController.update',
      'DELETE /comments/:comment comments.destroy PostController.destroy',
    ])

    const renamed = await collectRoutes(async () => {
      Route.apiResource('/posts.comments', PostController)
        .parameters({ posts: 'article' })
        .only(['show'])
      Route.apiResource('/people', PostController).parameters({ people: 'member' }).only(['show'])
    })
    expect(lines(renamed)).toEqual([
      'GET /posts/:article/comments/:comment posts.comments.show PostController.show',
      'GET /people/:member people.show PostController.show',
    ])
  })

  test('a :param in the resource path is an error that shows the nested form', async () => {
    await expect(
      collectRoutes(async () => {
        Route.apiResource('/posts/:post/comments', PostController)
      }),
    ).rejects.toThrow(
      "Route.apiResource('/posts/:post/comments'): write a nested resource with a dot: " +
        "Route.apiResource('/posts.comments', …) gives /posts/:post/comments/:comment.",
    )
  })

  test('the parameter is the singular of the segment', () => {
    expect(singular('posts')).toBe('post')
    expect(singular('categories')).toBe('category')
    expect(singular('people')).toBe('person')
    expect(singular('statuses')).toBe('status')
    expect(singular('boxes')).toBe('box')
    expect(singular('news')).toBe('news')
    expect(singular('blog_posts')).toBe('blog_post')
  })
})

describe('one controller method, two HTTP methods', () => {
  test('PUT and PATCH to the same method on the same path are allowed', () => {
    class UpdateController {
      update() {}
    }
    const patchToo = applyRoutesToControllers([
      {
        ...route('PUT', '/api/things/:thing', undefined, 'update', 'api'),
        controller: UpdateController,
      },
      {
        ...route('PATCH', '/api/things/:thing', undefined, 'update', 'api'),
        controller: UpdateController,
      },
    ])
    expect([...patchToo]).toEqual(['/api/things/:thing'])
  })

  test('other pairs (and PUT and PATCH on different paths) are still an error', () => {
    class OtherController {
      save() {}
      update() {}
    }
    expect(() =>
      applyRoutesToControllers([
        { ...route('GET', '/a', undefined, 'save', 'web'), controller: OtherController },
        { ...route('POST', '/a', undefined, 'save', 'web'), controller: OtherController },
      ]),
    ).toThrow('OtherController.save() is used for more than one HTTP method (GET, POST).')
    expect(() =>
      applyRoutesToControllers([
        { ...route('PUT', '/a/:id', undefined, 'update', 'web'), controller: OtherController },
        { ...route('PATCH', '/b/:id', undefined, 'update', 'web'), controller: OtherController },
      ]),
    ).toThrow(
      'OtherController.update() is used for PUT and PATCH on different paths (PUT /a/:id, PATCH /b/:id). ' +
        'Use the same path for both, or give each its own controller method.',
    )
  })
})

/** A route as `loadRoutes` gives it. */
function route(
  method: RouteDefinition['method'],
  path: string,
  name: string | undefined,
  action: string,
  file: 'api' | 'web',
): RouteDefinition {
  return {
    method,
    path,
    controller: PostController,
    action,
    middleware: [],
    file,
    ...(name === undefined ? {} : { name }),
  }
}

describe('checked at start-up (review)', () => {
  test('a @Param() name that a route path does not have stops start-up, naming what it has', () => {
    class ContactController {
      show(@Param('contact') id: string) {
        return id
      }
    }
    expect(() =>
      applyRoutesToControllers([
        {
          ...route('GET', '/api/contacts/:person', 'contacts.show', 'show', 'api'),
          controller: ContactController,
        },
      ]),
    ).toThrow(
      "ContactController.show() reads @Param('contact'), but its route GET /api/contacts/:person " +
        "has no :contact. It has: person. Use @Param('person'), or rename the route parameter.",
    )

    class BaseController {
      show(@Param('id') id: string) {
        return id
      }
    }
    class DealController extends BaseController {}
    expect(() =>
      applyRoutesToControllers([
        {
          ...route('GET', '/api/deals/:deal', undefined, 'show', 'api'),
          controller: DealController,
        },
      ]),
    ).toThrow(
      "DealController.show() reads @Param('id'), but its route GET /api/deals/:deal has no :id.",
    )

    // Every path of the method must have it; optional parts count.
    class FileController {
      index(@Param('folder') folder: string) {
        return folder
      }
    }
    expect(() =>
      applyRoutesToControllers([
        {
          ...route('GET', '/files{/:folder}', undefined, 'index', 'web'),
          controller: FileController,
        },
      ]),
    ).not.toThrow()
  })

  test('Laravel’s {name} stops the route file; {/:year} (optional) is fine', async () => {
    await expect(
      collectRoutes(async () => {
        Route.get('/greet/{name}', [PostController, 'show'])
      }),
    ).rejects.toThrow(
      "Route.get('/greet/{name}'): write :name, not {name}: Route.get('/greet/:name', …).",
    )
    await expect(
      collectRoutes(async () => {
        Route.get('/posts/{post}/comments/{comment?}', [PostController, 'show'])
      }),
    ).rejects.toThrow('write :post, not {post}')
    const routes = await collectRoutes(async () => {
      Route.get('/archive{/:year}', [PostController, 'index'])
    })
    expect(routes.map((route) => route.path)).toEqual(['/archive{/:year}'])
  })

  test('an optional parameter written :year? stops the route file, showing {/:year}', async () => {
    await expect(
      collectRoutes(async () => {
        Route.get('/reports/:year?', [PostController, 'index'])
      }),
    ).rejects.toThrow(
      "Route.get('/reports/:year?'): write an optional parameter as {/:year}: " +
        "Route.get('/reports{/:year}', …). route() leaves the part out without the parameter.",
    )
  })

  test('a resource without any standard method, or with a typo of one, is an error', async () => {
    class EmptyController {
      helper() {}
    }
    await expect(
      collectRoutes(async () => {
        Route.apiResource('/things', EmptyController)
      }),
    ).rejects.toThrow(
      "Route.apiResource('/things', EmptyController): EmptyController has none of the methods " +
        'index, store, show, update, destroy, so this makes no routes.',
    )
    class TypoController {
      index() {}
      destory() {}
    }
    await expect(
      collectRoutes(async () => {
        Route.resource('/things', TypoController)
      }),
    ).rejects.toThrow(
      "Route.resource('/things', TypoController): TypoController has destory(). Did you mean destroy()?",
    )
  })

  test('two resources with one name point to a group name prefix', () => {
    const fromResource = (file: 'api' | 'web'): RouteDefinition => ({
      ...route('GET', file === 'api' ? '/api/posts' : '/posts', 'posts.index', 'index', file),
      resource: `Route.apiResource('/posts')`,
    })
    expect(() => new NamedRoutes([fromResource('api'), fromResource('web')])).toThrow(
      "Two routes are named 'posts.index': GET /api/posts (PostController.index, routes/api.ts) and " +
        'GET /posts (PostController.index, routes/web.ts). Resources name their routes themselves: ' +
        "put one in Route.group({ name: 'api.' }, () => { … }) to give its names a prefix.",
    )
  })

  test('one controller in two resources with different middleware: the error says what to do', () => {
    class SharedController {
      index() {}
    }
    expect(() =>
      applyRoutesToControllers([
        {
          ...route('GET', '/api/a', undefined, 'index', 'api'),
          controller: SharedController,
          resource: "Route.apiResource('/a')",
        },
        {
          ...route('GET', '/api/b', undefined, 'index', 'api'),
          controller: SharedController,
          middleware: ['auth'],
          resource: "Route.apiResource('/b')",
        },
      ]),
    ).toThrow(
      'For resources: give each resource its own controller (a subclass is enough), or the same ' +
        'middleware (one Route.group()).',
    )
  })
})

describe('route() refuses what would make a wrong URL (review)', () => {
  const named = new NamedRoutes([
    route('GET', '/api/posts/:post', 'posts.show', 'show', 'api'),
    route('GET', '/api/posts', 'posts.index', 'index', 'api'),
  ])

  test('an object or a list as a path parameter, an object in the query', () => {
    expect(() => named.url('posts.show', { post: { id: 1 } }, {}, '')).toThrow(
      "route('posts.show'): the parameter post is an object. Pass text, a number or a model, like post.id.",
    )
    expect(() => named.url('posts.show', { post: ['a', 'b'] }, {}, '')).toThrow(
      "route('posts.show'): the parameter post is a list. Pass text, a number or a model, like post.id.",
    )
    expect(() => named.url('posts.index', { filter: { a: 1 } }, {}, '')).toThrow(
      "route('posts.index'): the query value filter is an object. Pass text, a number, a boolean or a list of them.",
    )
  })

  test('. and .. are encoded, like Laravel, so a browser does not go to another page', () => {
    expect(named.url('posts.show', { post: '..' }, { absolute: false }, '')).toBe(
      '/api/posts/%2E%2E',
    )
    expect(named.url('posts.show', { post: '.' }, { absolute: false }, '')).toBe('/api/posts/%2E')
    expect(named.url('posts.show', { post: '...' }, { absolute: false }, '')).toBe('/api/posts/...')
  })
})

test('singulars of common resource names', () => {
  const words: Record<string, string> = {
    users: 'user',
    posts: 'post',
    categories: 'category',
    companies: 'company',
    people: 'person',
    children: 'child',
    men: 'man',
    statuses: 'status',
    addresses: 'address',
    classes: 'class',
    boxes: 'box',
    taxes: 'tax',
    buses: 'bus',
    matches: 'match',
    churches: 'church',
    wishes: 'wish',
    caches: 'cache',
    houses: 'house',
    courses: 'course',
    cases: 'case',
    responses: 'response',
    sizes: 'size',
    images: 'image',
    invoices: 'invoice',
    pies: 'pie',
    ties: 'tie',
    movies: 'movie',
    cookies: 'cookie',
    days: 'day',
    keys: 'key',
    heroes: 'hero',
    potatoes: 'potato',
    shoes: 'shoe',
    videos: 'video',
    photos: 'photo',
    leaves: 'leaf',
    knives: 'knife',
    analyses: 'analysis',
    indices: 'index',
    criteria: 'criterion',
    quizzes: 'quiz',
    news: 'news',
    series: 'series',
    data: 'data',
    APIs: 'API',
    URLs: 'URL',
    deals: 'deal',
    notes: 'note',
    settings: 'setting',
    constructor: 'constructor',
    toString: 'toString',
    hasOwnProperty: 'hasOwnProperty',
  }
  expect(Object.fromEntries(Object.keys(words).map((word) => [word, singular(word)]))).toEqual(
    words,
  )
  expect(plural('constructor')).toBe('constructors')
  expect(plural('pie')).toBe('pies')
})

describe('trusted hosts: route() uses the request host only when it is trusted', () => {
  test('APP_URL’s host and its subdomains, STATEFUL_DOMAINS, TRUSTED_HOSTS; malformed never', () => {
    const hosts = new TrustedHosts(
      'https://example.com',
      ['spa.example.org', 'localhost:5173'],
      ['api.partner.test', '*.tenants.test'],
    )
    const trusted = [
      'example.com',
      'EXAMPLE.com',
      'example.com:8443',
      'shop.example.com',
      'a.b.example.com',
      'spa.example.org',
      'spa.example.org:443',
      'localhost:5173',
      'api.partner.test',
      'tenants.test',
      'one.tenants.test',
    ]
    const refused = [
      'evil.example',
      'example.com.evil.test',
      'evilexample.com',
      'evil.example@example.com',
      'example.com@evil.example',
      'example.com/x?y',
      'example.com?x',
      'example.com#x',
      'exa mple.com',
      'example.com:99999',
      'example.com:',
      'example.com:80x',
      '',
      'localhost:3000',
      'other.partner.test',
      'localhost:5174',
    ]
    expect(trusted.filter((host) => !hosts.trusts(host))).toEqual([])
    expect(refused.filter((host) => hosts.trusts(host))).toEqual([])
  })

  test('a local APP_URL trusts the local hosts on any port (marg dev, tests on a free port)', () => {
    const hosts = new TrustedHosts('http://localhost:3000', [], [])
    for (const host of ['localhost:3000', 'localhost:41234', '127.0.0.1:41234', '[::1]:3000']) {
      expect(hosts.trusts(host), host).toBe(true)
    }
    expect(hosts.trusts('evil.example')).toBe(false)
    expect(new TrustedHosts('https://example.com', [], []).trusts('127.0.0.1:3000')).toBe(false)
  })
})

describe('route conflicts: equally specific routes that match the same URL', () => {
  const entry = (method: string, path: string, where = 'X.y, routes/api.ts') => ({
    method,
    path,
    where,
  })

  test('found, also across api and web and with a wildcard; other methods and other shapes are fine', () => {
    expect(
      routeConflicts([
        entry('GET', '/api/posts/:post', 'PostController.show, routes/api.ts'),
        entry('PUT', '/api/posts/:slug'),
        entry('GET', '/api/posts/featured'),
        entry('GET', '/api/posts/:post/edit'),
        entry('GET', '/api/files/*path'),
        entry('GET', '/api/files/:file'),
        entry('GET', '/api/posts/:slug', 'BlogController.bySlug, routes/api.ts'),
        entry('GET', '/docs/*rest', 'A.a, routes/web.ts'),
        entry('GET', '/docs/*all', 'B.b, routes/web.ts'),
        entry('DELETE', '/api/posts/:post'),
        entry('DELETE', '/API/Posts/:id'),
      ]),
    ).toEqual([
      'GET /api/posts/:post (PostController.show, routes/api.ts) and GET /api/posts/:slug (BlogController.bySlug, routes/api.ts)',
      'GET /docs/*rest (A.a, routes/web.ts) and GET /docs/*all (B.b, routes/web.ts)',
      'DELETE /api/posts/:post (X.y, routes/api.ts) and DELETE /API/Posts/:id (X.y, routes/api.ts)',
    ])
  })

  test('optional parts count both ways', () => {
    expect(
      routeConflicts([entry('GET', '/reports{/:year}'), entry('GET', '/reports/:month')]),
    ).toHaveLength(1)
    expect(
      routeConflicts([entry('GET', '/reports{/:year}'), entry('GET', '/reports')]),
    ).toHaveLength(1)
  })
})
