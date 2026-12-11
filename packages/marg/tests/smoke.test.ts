import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { version } from '../src/index.js'

test('the marg package loads and knows its version', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  expect(version).toBe(packageJson.version)
  expect(version).toMatch(/^\d+\.\d+\.\d+/)
})
