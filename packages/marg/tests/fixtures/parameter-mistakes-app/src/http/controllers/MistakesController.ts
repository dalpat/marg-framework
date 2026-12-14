import type { ModuleRef } from '@nestjs/core'
import type { FormRequest } from 'marg/http'
import type { Post } from '../../models/Post.js'
import type { PostService } from '../../services/PostService.js'
import type { PostData, PostInput } from '../requests/PostInput.js'

class UpdatePostRequest {}

/** Routes use these methods, and nothing fills their parameters. */
export class MistakesController {
  interface(input: PostInput) {
    return input
  }

  alias(input: PostData) {
    return input
  }

  object({ title }: { title: string }) {
    return title
  }

  value(id: string, page: number) {
    return { id, page }
  }

  path(id: string) {
    return id
  }

  query(page: number) {
    return page
  }

  // @ts-expect-error no type: Marg reports it
  untyped(input) {
    return input
  }

  service(posts: PostService, moduleRef: ModuleRef) {
    return { posts, moduleRef }
  }

  model(post: Post) {
    return post
  }

  request(request: Request, form: FormRequest) {
    return { request, form }
  }

  nullable(input: PostInput | null) {
    return input
  }

  hidden(request: UpdatePostRequest) {
    return request
  }

  /** No route uses this one, so its parameter is fine. */
  helper(input: PostInput) {
    return input
  }
}
