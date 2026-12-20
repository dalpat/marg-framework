import { Param } from '@nestjs/common'

/** Some of the standard methods, show() before create(): /photos/create still reaches create(). */
export class PhotoController {
  index() {
    return { action: 'index' }
  }

  show(@Param('photo') photo: string) {
    return { action: 'show', photo }
  }

  create() {
    return { action: 'create' }
  }
}
