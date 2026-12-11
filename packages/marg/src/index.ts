/** marg: the Laravel way of working, on NestJS. Parts are imported from `marg/<part>`, e.g. `marg/http`. */
import { margVersion } from './cli/marg-package.js'

/** The installed marg version, like `0.1.0` (read from marg's own package.json). */
export const version: string = margVersion()
