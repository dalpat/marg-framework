import { expect, test } from 'vitest'
import { version } from '../src/index.js'

test('the marg package loads', () => {
  expect(version).toBe('0.0.0')
})
