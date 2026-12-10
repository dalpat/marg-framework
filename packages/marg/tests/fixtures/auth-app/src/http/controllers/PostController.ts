import { Param } from '@nestjs/common'
import { Auth, authorize, can } from 'marg/auth'
import { Post } from '../../models/Post.js'
import type { StorePostRequest } from '../requests/StorePostRequest.js'
import type { UpdatePostRequest } from '../requests/UpdatePostRequest.js'

export class PostController {
  async index() {
    if (!(await can('viewAny', Post))) return []
    return Post.query().orderBy('id').get()
  }

  async show(@Param('post') id: string) {
    const post = await Post.findOrFail(Number(id))
    await authorize('view', post)
    return post
  }

  store(request: StorePostRequest) {
    const user = Auth.user()
    if (user === null) throw new Error('authorize() lets only users in')
    return Post.create({ ...request.validated(), userId: user.id })
  }

  // The request class next to Nest's own @Param().
  async update(@Param('post') id: string, request: UpdatePostRequest) {
    const post = await Post.findOrFail(Number(id))
    return post.update(request.validated())
  }

  async destroy(@Param('post') id: string) {
    const post = await Post.findOrFail(Number(id))
    await authorize('delete', post)
    await post.delete()
    return { deleted: true }
  }
}
