import type { Comment } from '../../models/Comment.js'
import type { Post } from '../../models/Post.js'

export class CommentController {
  index(post: Post) {
    return post.comments().orderBy('id').get()
  }

  show(post: Post, comment: Comment) {
    return { post: post.id, comment: comment.id }
  }
}
