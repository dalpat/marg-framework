import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  driver: env.string('SESSION_DRIVER', 'memory'),
  lifetime: env.integer('SESSION_LIFETIME', 120),
  expireOnClose: false,
  cookie: 'marg_session',
  domain: env.string('SESSION_DOMAIN'),
  secure: false,
  sameSite: 'lax',
}))
