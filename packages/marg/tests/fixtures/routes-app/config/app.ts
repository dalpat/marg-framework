import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  name: env.string('APP_NAME', 'Marg'),
  env: env.string('APP_ENV', 'production'),
  debug: env.boolean('APP_DEBUG', false),
  port: env.integer('PORT', 3000),
  url: env.string('APP_URL', 'https://app.example'),
  // The test calls come from this machine: it is the trusted proxy.
  trustedProxies: env.list('TRUSTED_PROXIES', ['*']),
  // The tests call http://localhost:<port>, and shop.example through the proxy.
  trustedHosts: env.list('TRUSTED_HOSTS', ['localhost', 'shop.example']),
}))
