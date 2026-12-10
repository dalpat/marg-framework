import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  from: env.string('MAIL_FROM', 'hello@example.com'),
}))
