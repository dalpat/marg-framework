import { Param, Req } from '@nestjs/common'

/** Every standard method; each says which one ran. */
export class PostController {
  index(@Req() request: { method: string }) {
    return { action: 'index', method: request.method }
  }

  create() {
    return { action: 'create' }
  }

  store() {
    return { action: 'store' }
  }

  show(@Param('post') post: string) {
    return { action: 'show', post }
  }

  edit(@Param('post') post: string) {
    return { action: 'edit', post }
  }

  update(@Param('post') post: string, @Req() request: { method: string }) {
    return { action: 'update', post, method: request.method }
  }

  destroy(@Param('post') post: string) {
    return { action: 'destroy', post }
  }
}
