import type { GreetingService } from '../../greetings/GreetingService.js'

// A plain class: no decorator, no base class. GreetingModule (in bootstrap/app.ts) exports
// GreetingService, so Marg does not register a second one.
export class PlainController {
  constructor(readonly greetings: GreetingService) {}

  show() {
    return { plain: true, greeting: this.greetings.greet('Plain') }
  }
}
