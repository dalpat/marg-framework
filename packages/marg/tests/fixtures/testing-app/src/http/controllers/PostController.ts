import { HttpCode, Param } from '@nestjs/common'
import { Auth } from 'marg/auth'
import { DB } from 'marg/db'
import { Post } from '../../models/Post.js'
import type { StorePostRequest } from '../requests/StorePostRequest.js'

export class PostController {
  index() {
    return Post.query().orderBy('id').get()
  }

  store(request: StorePostRequest) {
    return Post.create({ ...request.validated(), userId: Auth.userOrFail().id })
  }

  show(@Param('post') id: string) {
    return Post.findOrFail(Number(id))
  }

  @HttpCode(204)
  async destroy(@Param('post') id: string) {
    await (await Post.findOrFail(Number(id))).delete()
  }

  /** Two posts in transactions: the inner one fails and is undone, the outer one stays. */
  async nested() {
    const userId = Auth.userOrFail().id
    await DB.transaction(async () => {
      await Post.create({ title: 'kept', userId })
      await DB.transaction(async () => {
        await Post.create({ title: 'undone', userId })
        throw new Error('undo the inner part')
      }).catch(() => {})
    })
    return { titles: (await Post.query().orderBy('id').get()).map((post) => post.title) }
  }
}
