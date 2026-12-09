import { readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

/** The folder of the `marg` package that is running now (it holds package.json, dist/, starter/). */
export const margPackageDirectory = resolve(import.meta.dirname, '..', '..')

/** The `marg` version that is running now. */
export function margVersion(): string {
  const packageJson: { version: string } = JSON.parse(
    readFileSync(join(margPackageDirectory, 'package.json'), 'utf8'),
  )
  return packageJson.version
}

/**
 * True when marg runs from a checkout of the Marg repo (someone works on Marg itself), and not
 * from an installed package (which always lives inside a node_modules folder).
 */
export function runsFromMargRepo() {
  return !margPackageDirectory.split(sep).includes('node_modules')
}
