import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { margPackageDirectory } from './marg-package.js'

/**
 * `marg test`: runs the app's tests with Vitest, once (like `php artisan test`). `--watch` keeps
 * running them on changes; any other argument goes to Vitest (`marg test tests/feature/posts`).
 * Returns Vitest's exit code.
 */
export function runTests(appFolder: string, args: readonly string[]): number {
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    console.error('Run `marg test` inside a Marg app (a folder with bootstrap/app.ts).')
    return 1
  }
  const vitest = findVitest()
  if (vitest === undefined) {
    console.error(
      'Vitest is not installed in this app. Run `pnpm add -D vitest` (or `npm install -D vitest`).',
    )
    return 1
  }
  const watch = args.includes('--watch')
  const rest = args.filter((arg) => arg !== '--watch')
  const result = spawnSync(process.execPath, [vitest, watch ? 'watch' : 'run', ...rest], {
    cwd: appFolder,
    stdio: 'inherit',
  })
  return result.status ?? 1
}

/**
 * Vitest's command, as `marg/testing` sees it: the same copy, so the tests and the runner agree
 * (the app's own Vitest, once the app installed marg).
 */
function findVitest(): string | undefined {
  const require = createRequire(join(margPackageDirectory, 'package.json'))
  let packageJsonFile: string
  try {
    packageJsonFile = require.resolve('vitest/package.json')
  } catch {
    return undefined
  }
  const { bin }: { bin: { vitest: string } } = JSON.parse(readFileSync(packageJsonFile, 'utf8'))
  return join(dirname(packageJsonFile), bin.vitest)
}
