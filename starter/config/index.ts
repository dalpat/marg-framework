// Lists every config file, so `Config` knows their types. Add one line per file in config/.
import type { ConfigFilesIn } from 'marg/core'

export { default as app } from './app.js'

declare module 'marg/core' {
  interface ConfigFiles extends ConfigFilesIn<typeof import('./index.js')> {}
}
