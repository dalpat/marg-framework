import { HttpCode, Param } from '@nestjs/common'
import type { Comment } from '../../models/Comment.js'
import type { User } from '../../models/User.js'
import type { UpdateCommentRequest } from '../requests/UpdateCommentRequest.js'

/** Takes only the comment of /posts/:post/comments/:comment: the post is checked anyway. */
export class ChildCommentController {
  show(comment: Comment) {
    return { comment: comment.id }
  }

  update(comment: Comment, request: UpdateCommentRequest) {
    return comment.update(request.validated())
  }

  @HttpCode(204)
  async destroy(comment: Comment) {
    await comment.delete()
  }

  param(@Param('post') post: string, comment: Comment) {
    return { post, comment: comment.id }
  }

  /** /users/:user/posts/:post/comments/:comment, without the post. */
  deep(user: User, comment: Comment) {
    return { user: user.id, comment: comment.id }
  }

  open(comment: Comment) {
    return { comment: comment.id }
  }
}
