// Lists every config file, so `Config` knows their types. Add one line per file in config/.
import type { ConfigFilesIn } from 'marg/core'

export { default as app } from './app.js'
export { default as cache } from './cache.js'
export { default as cors } from './cors.js'
export { default as database } from './database.js'
export { default as session } from './session.js'

declare module 'marg/core' {
  interface ConfigFiles extends ConfigFilesIn<typeof import('./index.js')> {}
}
