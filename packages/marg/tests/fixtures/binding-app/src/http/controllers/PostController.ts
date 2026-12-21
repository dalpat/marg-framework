import { HttpCode } from '@nestjs/common'
import { authorize } from 'marg/auth'
import { Post } from '../../models/Post.js'
import type { UpdatePostRequest } from '../requests/UpdatePostRequest.js'

export class PostController {
  index() {
    return Post.query().orderBy('id').get()
  }

  show(post: Post) {
    return post
  }

  update(post: Post, request: UpdatePostRequest) {
    return post.update(request.validated())
  }

  @HttpCode(204)
  async destroy(post: Post) {
    await authorize('delete', post)
    await post.delete()
  }

  guarded(post: Post) {
    return { open: post.title }
  }

  early(post: Post) {
    return post
  }
}
