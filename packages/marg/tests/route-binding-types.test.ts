/**
 * The types of route model binding, as an app sees them. The bound models come from
 * fixtures/binding-app/routes/types.ts (written by `marg route:types`; route-types.test.ts checks
 * that it is up to date). `pnpm test` type-checks this file first; the functions below never run
 * (they only need to compile, and each @ts-expect-error must be one).
 */
import { expect, expectTypeOf, test } from 'vitest'
import {
  FormRequest,
  type Request,
  Route,
  type RouteModelOf,
  route,
  routeModel,
} from '../src/http/index.js'
import { PostController } from './fixtures/binding-app/src/http/controllers/PostController.js'
import type { Comment } from './fixtures/binding-app/src/models/Comment.js'
import type { Post } from './fixtures/binding-app/src/models/Post.js'
import type { Tag } from './fixtures/binding-app/src/models/Tag.js'

// Each failing line has a passing line next to it.

function routeTakesAModelOfTheRightClass(post: Post, comment: Comment, tag: Tag) {
  route('binding.posts.show', { post })
  route('binding.posts.show', post) // a bare model: the route has one parameter
  route('binding.posts.show', post, { absolute: false })
  // @ts-expect-error a bare Comment is not a Post
  route('binding.posts.show', comment)
  // @ts-expect-error a bare model needs a route with one parameter
  route('binding.posts.comments.show', comment)
  route('binding.posts.show', { post: 1 })
  // @ts-expect-error a Comment is not a Post
  route('binding.posts.show', { post: comment })
  route('binding.posts.comments.show', { post, comment })
  // @ts-expect-error :comment binds a Comment
  route('binding.posts.comments.show', { post, comment: post })
  route('binding.tags.show', { tag })
  // @ts-expect-error :tag binds a Tag
  route('binding.tags.show', { tag: post })
  route('binding.posts.index', { page: 2 })
  // @ts-expect-error a model only for a parameter the route binds (not in the query)
  route('binding.posts.index', { page: post })
  // @ts-expect-error other objects are still refused
  route('binding.posts.show', { post: { id: 1 } })
}

class UpdateRequest extends FormRequest {
  authorize() {
    expectTypeOf(this.route('post')).toEqualTypeOf<Post>()
    expectTypeOf(this.route('comment')).toEqualTypeOf<Comment>()
    // @ts-expect-error 'pots' binds no model
    this.route('pots')
    return this.can('update', this.route('post'))
  }

  rules() {
    return {}
  }
}

function middlewareReadsTheModel(request: Request) {
  expectTypeOf(routeModel(request, 'post')).toEqualTypeOf<Post>()
  expectTypeOf(routeModel(request, 'tag')).toEqualTypeOf<Tag>()
  // @ts-expect-error 'tags' binds no model
  routeModel(request, 'tags')
  // Only the name is an error: what it gives is `any`, so the line has no second error.
  expectTypeOf<RouteModelOf<'tags'>>().toBeAny()
  expectTypeOf<
    Parameters<typeof routeModel<'tags'>>[1]
  >().toEqualTypeOf<'No route binds a model to :tags. Added the route? Run: marg route:types'>()
}

function bindByIsTyped() {
  Route.get('/x/:post', [PostController, 'show']).bindBy({ post: 'title' })
  // @ts-expect-error 'titel' is not a column of Post
  Route.get('/x/:post', [PostController, 'show']).bindBy({ post: 'titel' })
  // @ts-expect-error 'pots' is not a parameter that binds a model
  Route.get('/x/:post', [PostController, 'show']).bindBy({ pots: 'title' })
  Route.apiResource('/posts', PostController).bindBy({ post: 'votes' }).withoutScopedBindings()
  // @ts-expect-error 'vote' is not a column of Post
  Route.apiResource('/posts', PostController).bindBy({ post: 'vote' })
  Route.get('/x/:post', [PostController, 'show']).withoutScopedBindings().name('x')
}

test('the type checks above compile', () => {
  expect([
    routeTakesAModelOfTheRightClass,
    UpdateRequest,
    middlewareReadsTheModel,
    bindByIsTyped,
  ]).toHaveLength(4)
})
