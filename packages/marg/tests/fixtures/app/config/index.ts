// Lists every config file, so `Config` knows their types. One line per file in config/.
import type { ConfigFilesIn } from 'marg/core'

export { default as app } from './app.js'
export { default as services } from './services.js'

declare module 'marg/core' {
  interface ConfigFiles extends ConfigFilesIn<typeof import('./index.js')> {}
}
