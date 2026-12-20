/**
 * The types of named routes and resources, as an app sees them. The names come from
 * fixtures/routes-app/routes/types.ts (written by `marg route:types`; route-types.test.ts checks
 * that it is up to date). `pnpm test` type-checks this file first; the functions below never run
 * (they only need to compile, and each @ts-expect-error must be one).
 */
import { expect, expectTypeOf, test } from 'vitest'
import { Route, type RouteName, route } from '../src/http/index.js'
import { PhotoController } from './fixtures/routes-app/src/http/controllers/PhotoController.js'
import { PostController } from './fixtures/routes-app/src/http/controllers/PostController.js'

// Each failing line has a passing line next to it.

function unknownNamesSayWhatToDo() {
  // A name that is not in routes/types.ts: the parameter type is a message.
  expectTypeOf<
    Parameters<typeof route<'dashbord'>>[0]
  >().toEqualTypeOf<"Unknown route name 'dashbord'. Added a route? Run: marg route:types">()
  // @ts-expect-error only the name is wrong (not the number of arguments)
  route('dashbord')
  // @ts-expect-error only the name is wrong
  route('posts.shw', { post: 1 })
}

function namesAreTyped() {
  route('posts.show', { post: 1 })
  // @ts-expect-error 'posts.shw' is not a route name
  route('posts.shw', { post: 1 })
  route('links')
  // @ts-expect-error a name must be a known name, not any string
  route('links' as string)
  expectTypeOf<'posts.index'>().toExtend<RouteName>()
  expectTypeOf<'admin.posts.show'>().toExtend<RouteName>()
}

function parametersAreTyped() {
  route('posts.show', { post: '1' })
  // @ts-expect-error the parameter post is missing
  route('posts.show', {})
  // @ts-expect-error the parameters are missing
  route('posts.show')
  // @ts-expect-error post must be a string or a number
  route('posts.show', { post: true })
  // @ts-expect-error a typo in the parameter name: post is missing
  route('posts.show', { pots: 1 })
  route('admin.posts.show', { id: 5 })
  // @ts-expect-error parameters() renamed it to id
  route('admin.posts.show', { post: 5 })
  route('posts.comments.index', { post: 3 })
  // @ts-expect-error the nested route needs post
  route('posts.comments.index', { comment: 3 })
}

function extraParametersAreTheQueryString() {
  route('posts.index', { page: 2, tags: ['a', 'b'], draft: true, q: null })
  route('posts.show', { post: 1, page: 2 })
  // @ts-expect-error a query value is a string, number, boolean or a list of them
  route('posts.index', { filter: { a: 1 } })
}

function optionsAreTyped() {
  route('posts.show', { post: 1 }, { absolute: false })
  route('links', {}, { absolute: true })
  // @ts-expect-error absolute is a boolean
  route('links', {}, { absolute: 'no' })
  expectTypeOf(route('links')).toEqualTypeOf<string>()
}

function resourcesAreTyped() {
  Route.apiResource('/posts', PostController).only(['index', 'show'])
  // @ts-expect-error apiResource() has no create
  Route.apiResource('/posts', PostController).only(['create'])
  Route.resource('/posts', PostController).except(['create', 'edit'])
  // @ts-expect-error 'shw' is not a resource method
  Route.resource('/posts', PostController).except(['shw'])
  Route.resource('/photos', PhotoController).only(['index', 'show', 'create'])
  // @ts-expect-error PhotoController has no store()
  Route.resource('/photos', PhotoController).only(['store'])
  Route.apiResource('/posts.comments', PostController).parameters({ posts: 'article' }).shallow()
  // @ts-expect-error 'post' is not a segment of '/posts.comments' (posts, comments)
  Route.apiResource('/posts.comments', PostController).parameters({ post: 'article' })
  Route.apiResource('/posts', PostController).middleware('auth').only(['index'])
  // @ts-expect-error 'auht' is not a route middleware
  Route.apiResource('/posts', PostController).middleware('auht')
  Route.group({ prefix: '/admin', name: 'admin.' }, () => {})
  // @ts-expect-error a group name is text
  Route.group({ name: 1 }, () => {})
  Route.get('/links', [PostController, 'index']).name('links').middleware('auth')
}

test('the type checks above compile', () => {
  expect([
    unknownNamesSayWhatToDo,
    namesAreTyped,
    parametersAreTyped,
    extraParametersAreTheQueryString,
    optionsAreTyped,
    resourcesAreTyped,
  ]).toHaveLength(6)
})
