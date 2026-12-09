import { Injectable, Param } from '@nestjs/common'
import { Controller } from 'marg/http'
import { GreetingService } from '../../greetings/GreetingService.js'

/** Uses constructor injection. The class decorator makes TypeScript record the parameter types. */
@Injectable()
export class GreetingController extends Controller {
  constructor(private readonly greetings: GreetingService) {
    super()
  }

  show(@Param('name') name: string) {
    return { greeting: this.greetings.greet(name) }
  }
}
