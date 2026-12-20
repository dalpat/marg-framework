import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  name: env.string('APP_NAME', 'Marg'),
  env: env.string('APP_ENV', 'production'),
  port: env.integer('PORT', 3000),
}))
