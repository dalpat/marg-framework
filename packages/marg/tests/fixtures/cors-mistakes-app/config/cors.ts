import { defineConfig } from 'marg/core'

// Each value is of the wrong kind; Marg lists them all at start-up.
export default defineConfig(() => ({
  paths: 'api/*',
  originPatterns: ['^https://('],
  maxAge: -1,
  credentials: 'yes',
}))
