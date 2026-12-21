// The named routes of the app, from routes/api.ts and routes/web.ts (`marg route:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a route changes;
// `marg route:types --check` fails when it is out of date.

import type { Comment } from '../src/models/Comment.js'
import type { Post } from '../src/models/Post.js'
import type { Profile } from '../src/models/Profile.js'
import type { Tag } from '../src/models/Tag.js'
import type { User } from '../src/models/User.js'

declare module 'marg/http' {
  interface RouteNames {
    'binding.any.comment': {
      path: '/api/any/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post; comment: Comment }
    }
    'binding.child.posts.comments.destroy': {
      path: '/api/child/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post; comment: Comment }
    }
    'binding.child.posts.comments.show': {
      path: '/api/child/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post; comment: Comment }
    }
    'binding.child.posts.comments.update': {
      path: '/api/child/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post; comment: Comment }
    }
    'binding.posts.by-title': {
      path: '/api/by-title/:post'
      parameters: 'post'
      models: { post: Post }
    }
    'binding.posts.comments.index': {
      path: '/api/posts/:post/comments'
      parameters: 'post'
      models: { post: Post }
    }
    'binding.posts.comments.show': {
      path: '/api/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post; comment: Comment }
    }
    'binding.posts.destroy': {
      path: '/api/posts/:post'
      parameters: 'post'
      models: { post: Post }
    }
    'binding.posts.index': { path: '/api/posts'; parameters: never }
    'binding.posts.show': { path: '/api/posts/:post'; parameters: 'post'; models: { post: Post } }
    'binding.posts.update': { path: '/api/posts/:post'; parameters: 'post'; models: { post: Post } }
    'binding.shallow.comments.show': {
      path: '/api/shallow/comments/:comment'
      parameters: 'comment'
      models: { comment: Comment }
    }
    'binding.shallow.posts.comments.index': {
      path: '/api/shallow/posts/:post/comments'
      parameters: 'post'
      models: { post: Post }
    }
    'binding.tags.show': { path: '/api/tags/:tag'; parameters: 'tag'; models: { tag: Tag } }
  }

  interface RouteModels {
    comment: Comment
    post: Post
    profile: Profile
    tag: Tag
    user: User
  }
}
