import { route } from 'marg/http'
import type { Post } from '../../models/Post.js'
import type { Tag } from '../../models/Tag.js'

/** route() with models: their route key, or the route's .bindBy() column. */
export class LinkController {
  show(post: Post, tag: Tag) {
    return {
      post: route('binding.posts.show', { post }, { absolute: false }),
      byTitle: route('binding.posts.by-title', { post }, { absolute: false }),
      tag: route('binding.tags.show', { tag }, { absolute: false }),
    }
  }
}
