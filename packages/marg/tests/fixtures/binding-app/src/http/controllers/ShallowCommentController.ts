import type { Comment } from '../../models/Comment.js'
import type { Post } from '../../models/Post.js'

export class ShallowCommentController {
  index(post: Post) {
    return { post: post.id }
  }

  show(comment: Comment) {
    return { comment: comment.id, post: comment.postId }
  }
}
