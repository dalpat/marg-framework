import type { INestApplicationContext } from '@nestjs/common'
import { afterEach, expect, test } from 'vitest'
import {
  createFacade,
  type FacadeRoot,
  startFacadeRoot,
  stopFacadeRoot,
} from '../src/core/facade.js'
import { Config } from '../src/core/index.js'

const roots: FacadeRoot[] = []

function startRoot() {
  const root = startFacadeRoot()
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) stopFacadeRoot(root)
})

class Counter {
  count = 0
  increment() {
    this.count += 1
    return this.count
  }
}

test('Config before the app started gives a clear error', () => {
  expect(() => Config.app).toThrow('Config is not ready: the app has not started yet.')
})

test('a facade gets a value the app bound while it starts', () => {
  const Settings = createFacade<{ name: string }>('Settings', 'settings')
  startRoot().bind('settings', { name: 'Shop' })

  expect(Settings.name).toBe('Shop')
  expect({ ...Settings }).toEqual({ name: 'Shop' })
})

test("a facade gets a service from Nest's container, and its methods keep `this`", () => {
  const counter = new Counter()
  const CounterFacade = createFacade<Counter>('Counter', Counter)
  const nest = { get: (token: unknown) => (token === Counter ? counter : undefined) }

  const root = startRoot()
  expect(() => CounterFacade.increment()).toThrow(
    'Counter is not ready yet: the app is still starting.',
  )

  root.useContainer(nest as unknown as INestApplicationContext)
  const { increment } = CounterFacade
  expect(increment()).toBe(1)
  expect(CounterFacade.increment()).toBe(2)
})

test('a facade is read-only', () => {
  const Settings = createFacade<{ name: string }>('Settings', 'settings')
  startRoot().bind('settings', { name: 'Shop' })

  expect(() => {
    Settings.name = 'Other'
  }).toThrow('Settings is read-only.')
})

test('when an app stops, facades use the app that ran before it', () => {
  const Settings = createFacade<{ name: string }>('Settings', 'settings')
  startRoot().bind('settings', { name: 'first' })
  const second = startRoot()
  second.bind('settings', { name: 'second' })

  expect(Settings.name).toBe('second')
  stopFacadeRoot(second)
  expect(Settings.name).toBe('first')
})
