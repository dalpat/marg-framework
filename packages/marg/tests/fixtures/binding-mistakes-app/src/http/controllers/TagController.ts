import { Param } from '@nestjs/common'
import type { Post } from '../../models/Post.js'
import type { Tag } from '../../models/Tag.js'

export class TagController {
  /** Post has no tags(), Tag has no post(): nothing links them. */
  show(post: Post, tag: Tag) {
    return { post, tag }
  }

  /** :post is a plain value here, so .bindBy() has nothing to look up. */
  plain(@Param('post') post: string) {
    return { post }
  }
}
