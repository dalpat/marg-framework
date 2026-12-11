import { defineConfig } from 'marg/core'

// Sessions in memory: `marg dev` tests check which requests get the session cookie.
export default defineConfig(() => ({ driver: 'memory' }))
