import { createApp } from 'marg/core'
import { GreetingModule } from '../src/greetings/GreetingModule.js'

export default createApp({
  imports: [GreetingModule],
})
