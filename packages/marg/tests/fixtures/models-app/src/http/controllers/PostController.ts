import { Param } from '@nestjs/common'
import { Post } from '../../models/Post.js'

export class PostController {
  index() {
    return Post.query().with('author').latest('id').paginate(2)
  }

  show(@Param('post') id: string) {
    return Post.query().with('author', 'tags').findOrFail(Number(id))
  }
}
