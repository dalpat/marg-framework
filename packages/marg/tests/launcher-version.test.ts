/** The `marg` installer command (launcher/, Rust) must have the same version as this package. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

test('launcher/Cargo.toml and Cargo.lock have the version of packages/marg/package.json', () => {
  const root = join(import.meta.dirname, '..', '..', '..')
  const { version } = JSON.parse(readFileSync(join(root, 'packages/marg/package.json'), 'utf8'))
  const cargo = readFileSync(join(root, 'launcher/Cargo.toml'), 'utf8')
  const lock = readFileSync(join(root, 'Cargo.lock'), 'utf8')
  const hint = 'Run: node scripts/sync-launcher-version.js'
  expect(cargo.match(/^version = "(.*)"$/m)?.[1], hint).toBe(version)
  expect(lock.match(/^name = "marg"\nversion = "(.*)"$/m)?.[1], hint).toBe(version)
})
