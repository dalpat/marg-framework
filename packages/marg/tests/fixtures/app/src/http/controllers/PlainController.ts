import { Injectable } from '@nestjs/common'
import { GreetingService } from '../../greetings/GreetingService.js'

// A plain class: it does not extend Marg's Controller, and its constructor needs no super().
@Injectable()
export class PlainController {
  constructor(private readonly greetings: GreetingService) {}

  show() {
    return { plain: true, greeting: this.greetings.greet('Plain') }
  }
}
