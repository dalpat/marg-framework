import { route } from 'marg/http'

export class LinkController {
  index() {
    return {
      show: route('posts.show', { post: 1 }),
      relative: route('posts.show', { post: 1 }, { absolute: false }),
      query: route('posts.index', { page: 2, tags: ['a', 'b'] }),
      admin: route('admin.posts.show', { id: 5 }),
      shallow: route('comments.show', { comment: 9 }),
      nested: route('posts.comments.index', { post: 3 }),
      home: route('home'),
    }
  }

  home() {
    return { home: route('home') }
  }
}
