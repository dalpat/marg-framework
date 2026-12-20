import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  paths: ['api/*'],
  origins: env.list('CORS_ALLOWED_ORIGINS', ['*']),
  originPatterns: env.list('CORS_ORIGIN_PATTERNS', ['^https://[a-z0-9-]+\\.preview\\.example$']),
  methods: ['*'],
  headers: ['*'],
  exposedHeaders: ['X-RateLimit-Remaining'],
  maxAge: 600,
  // Only for the start-up error test.
  credentials: env.boolean('CORS_CREDENTIALS', false),
}))
