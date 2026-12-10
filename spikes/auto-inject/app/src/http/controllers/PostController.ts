// `import type`: this import is erased at runtime, so Marg must import PostService itself.
import type { PostService } from '../../services/PostService.js'
import { Clock } from '../../services/Clock.js'
import Mailer from '../../services/Mailer.js'
import { ModuleRef } from '@nestjs/core'

// A plain class: no @Injectable(), no base class, no super().
export class PostController {
  constructor(
    private posts: PostService,
    private readonly clock: Clock,
    private mailer: Mailer,
    private moduleRef: ModuleRef,
  ) {}

  index() {
    return {
      posts: this.posts.all(),
      today: this.clock.today(),
      mail: this.mailer.send('ana@example.test'),
      fromPackage: typeof this.moduleRef?.get === 'function',
    }
  }
}
