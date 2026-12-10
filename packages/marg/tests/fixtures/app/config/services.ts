import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  stripe: {
    key: env.require('STRIPE_KEY'),
    timeoutSeconds: env.number('STRIPE_TIMEOUT', 2.5),
    webhookSecret: env.string('STRIPE_WEBHOOK_SECRET'),
  },
  cors: {
    origins: env.list('CORS_ORIGINS', []),
  },
}))
