import { expect, test } from 'vitest'
import { Controller, Route } from '../src/http/index.js'
import { collectRoutes } from '../src/http/route.js'

class PostController extends Controller {
  index() {
    return []
  }

  show() {
    return {}
  }
}

test('route files read like English and record each route', async () => {
  const routes = await collectRoutes(async () => {
    Route.get('/posts', [PostController, 'index'])
    Route.group({ prefix: '/admin' }, () => {
      Route.delete('/posts/:post', [PostController, 'show'])
    })
  })

  expect(routes).toEqual([
    { method: 'GET', path: '/posts', controller: PostController, action: 'index', middleware: [] },
    {
      method: 'DELETE',
      path: '/admin/posts/:post',
      controller: PostController,
      action: 'show',
      middleware: [],
    },
  ])
})

test('route middleware: from groups (outer first), then the route’s own .middleware()', async () => {
  const routes = await collectRoutes(async () => {
    Route.group({ middleware: ['auth'] }, () => {
      Route.group({ prefix: '/admin', middleware: ['guest'] }, () => {
        Route.get('/posts', [PostController, 'index'])
      })
      Route.get('/me', [PostController, 'show'])
    })
    Route.get('/login', [PostController, 'show']).middleware('guest')
  })

  expect(routes.map((route) => [route.path, route.middleware])).toEqual([
    ['/admin/posts', ['auth', 'guest']],
    ['/me', ['auth']],
    ['/login', ['guest']],
  ])
})

test('route middleware names are typed, and checked when the route file loads', async () => {
  const withTypo = () =>
    collectRoutes(async () => {
      // @ts-expect-error 'auht' is not a route middleware
      Route.get('/me', [PostController, 'show']).middleware('auht')
    })
  await expect(withTypo()).rejects.toThrow(
    "A route file: unknown route middleware 'auht'. Use one of: auth, guest, or a middleware class.",
  )
})

test('a typo in the method name is a TypeScript error', () => {
  // This function is never called. `pnpm test` type-checks this file first (tsc), and the
  // expect-error comment below fails that check if the typo stops being an error.
  const defineRoutesWithTypo = () => {
    // @ts-expect-error 'indx' is not a method of PostController
    Route.get('/posts', [PostController, 'indx'])
  }

  expect(defineRoutesWithTypo).toBeTypeOf('function')
})

test('a route outside a route file gives a helpful error', () => {
  expect(() => Route.get('/posts', [PostController, 'index'])).toThrow(/outside a route file/)
})
