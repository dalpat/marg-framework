import { Param } from '@nestjs/common'

export class CommentController {
  index(@Param('post') post: string) {
    return { action: 'index', post }
  }

  store(@Param('post') post: string) {
    return { action: 'store', post }
  }

  show(@Param('comment') comment: string) {
    return { action: 'show', comment }
  }
}
