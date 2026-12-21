import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  name: env.string('APP_NAME', 'Marg'),
  env: env.string('APP_ENV', 'production'),
  debug: env.boolean('APP_DEBUG', false),
  port: env.integer('PORT', 3000),
  key: env.string('APP_KEY'),
}))
