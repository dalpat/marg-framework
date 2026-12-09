import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { findAppMargCommand } from '../src/cli/hand-over.js'

let appFolder: string | undefined

afterEach(() => {
  if (appFolder) rmSync(appFolder, { recursive: true, force: true })
})

function writeJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value))
}

test("inside an app, marg hands over to the app's own marg", () => {
  appFolder = mkdtempSync(join(tmpdir(), 'marg-app-'))
  writeJson(join(appFolder, 'package.json'), { dependencies: { marg: '1.2.3' } })
  mkdirSync(join(appFolder, 'node_modules', 'marg'), { recursive: true })
  writeJson(join(appFolder, 'node_modules', 'marg', 'package.json'), {
    name: 'marg',
    bin: { marg: './dist/cli/bin.js' },
  })
  mkdirSync(join(appFolder, 'src'))

  expect(findAppMargCommand(join(appFolder, 'src'))).toBe(
    join(appFolder, 'node_modules', 'marg', 'dist', 'cli', 'bin.js'),
  )
})

test('outside an app, marg does the work itself', () => {
  appFolder = mkdtempSync(join(tmpdir(), 'marg-app-'))

  expect(findAppMargCommand(appFolder)).toBeUndefined()
})
