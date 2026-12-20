// Lists every config file. No config/cors.ts: Marg's CORS defaults apply (an app made before it).
import type { ConfigFilesIn } from 'marg/core'

export { default as app } from './app.js'

declare module 'marg/core' {
  interface ConfigFiles extends ConfigFilesIn<typeof import('./index.js')> {}
}
