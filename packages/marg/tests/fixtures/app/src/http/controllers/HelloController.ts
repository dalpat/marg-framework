import { Controller } from 'marg/http'

export class HelloController extends Controller {
  index() {
    return { message: 'Hello from Marg' }
  }

  store() {
    return { stored: true }
  }

  home() {
    return { page: 'home' }
  }
}
