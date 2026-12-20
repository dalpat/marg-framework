import { Param } from '@nestjs/common'

/** The admin's posts: the parameter is renamed to id (`.parameters({ posts: 'id' })`). */
export class AdminPostController {
  index() {
    return { action: 'admin index' }
  }

  show(@Param('id') id: string) {
    return { action: 'admin show', id }
  }
}
