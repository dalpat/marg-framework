import type { AppCode } from './discovery.js'
import { createFacade } from './facade.js'

/** The token under which the running app's code location is bound (see `startApp`). @internal */
export const appCodeToken = Symbol.for('marg.appCode')

/**
 * Where the running app's code is (`dist/` or the TypeScript source) and its file extension.
 * Factories use it to find `database/factories/`. @internal
 */
export const AppCodeLocation: AppCode = createFacade<AppCode>('The app', appCodeToken)
