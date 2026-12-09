import { Injectable } from '@nestjs/common'

@Injectable()
export class GreetingService {
  greet(name: string) {
    return `Hello, ${name}!`
  }
}
