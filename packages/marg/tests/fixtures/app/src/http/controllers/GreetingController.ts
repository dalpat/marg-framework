import { Injectable, Param } from '@nestjs/common'
import { Controller } from 'marg/http'
import type { GreetingService } from '../../greetings/GreetingService.js'

/**
 * The Nest way still works: with @Injectable(), TypeScript records the constructor types itself.
 * With `import type` it records `Object`, and Marg fills in the class.
 */
@Injectable()
export class GreetingController extends Controller {
  constructor(private readonly greetings: GreetingService) {
    super()
  }

  show(@Param('name') name: string) {
    return { greeting: this.greetings.greet(name) }
  }
}
