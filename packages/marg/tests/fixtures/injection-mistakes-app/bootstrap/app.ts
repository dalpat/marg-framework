import { createApp } from 'marg/core'
import { SecretModule } from '../src/secrets/SecretModule.js'

export default createApp({
  imports: [SecretModule],
})
