import { ModuleRef } from '@nestjs/core'
import type Mailer from '../../services/Mailer.js'
import type { PostService } from '../../services/PostService.js'

// A plain class with constructor parameters: no @Injectable(), and PostService is not listed in
// any module. `import type`, a default export and a class from a package all work.
export class PostController {
  constructor(
    readonly posts: PostService,
    private readonly mailer: Mailer,
    private readonly moduleRef: ModuleRef,
  ) {}

  index() {
    return {
      posts: this.posts.all(),
      mail: this.mailer.send('ana@example.test'),
      hasModuleRef: this.moduleRef instanceof ModuleRef,
    }
  }
}
