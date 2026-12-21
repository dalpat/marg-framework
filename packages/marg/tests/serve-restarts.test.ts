/**
 * When `marg serve` restarts the app: once per save, after the last compile. A save of a route
 * file makes route:types write routes/types.ts, which makes the compiler run again; one save can
 * also start two compiles (the editor writes the file twice). The compiler, route:types and the
 * clock are simulated here, so the order of events is exact (a real run only shows it under load).
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CompileRestarts } from '../src/cli/serve.js'

/** A route:types run that ends when the test says so. */
function controlledRuns() {
  const runs: { done(wrote: boolean): void }[] = []
  const routeTypes = () =>
    new Promise<boolean>((resolve) => {
      runs.push({ done: resolve })
    })
  return { runs, routeTypes }
}

let restarts: number
let writtenAt: number | undefined
/** What the compiler wrote to dist/ (a compile that changed nothing leaves it as it was). */
let output: string

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  restarts = 0
  writtenAt = undefined
  output = 'first'
})
afterEach(() => {
  vi.useRealTimers()
})

function setup() {
  const { runs, routeTypes } = controlledRuns()
  const planner = new CompileRestarts({
    routeTypes,
    routeTypesWrittenAt: () => writtenAt,
    outputSignature: () => output,
    restart: () => {
      restarts++
    },
  })
  return { runs, planner }
}

/** A compile that writes new code to dist/. */
function compileWithChanges(planner: CompileRestarts) {
  planner.compileStarted()
  output = `changed at ${Date.now()}`
  planner.compileDone()
}

/** route:types writes routes/types.ts now (its file time), and its run ends. */
function writeTypes(run: { done(wrote: boolean): void }) {
  writtenAt = Date.now()
  run.done(true)
}

test('one compile, nothing to write: one restart', async () => {
  const { runs, planner } = setup()
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[0]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})

test('a save that writes routes/types.ts: one restart, after the compile that has it', async () => {
  const { runs, planner } = setup()
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  writeTypes(runs[0] as never)
  await vi.advanceTimersByTimeAsync(300)
  planner.compileStarted() // routes/types.ts changed
  await vi.advanceTimersByTimeAsync(500)
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[1]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})

test('one save, two compiles, and the compiler notices routes/types.ts late: still one restart', async () => {
  const { runs, planner } = setup()
  // The save: compile 1 ends, route:types starts (slow under load).
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  // The second write event of the same save: compile 2 starts while route:types runs.
  await vi.advanceTimersByTimeAsync(100)
  planner.compileStarted()
  await vi.advanceTimersByTimeAsync(600)
  writeTypes(runs[0] as never) // run 1 wrote routes/types.ts
  await vi.advanceTimersByTimeAsync(100)
  planner.compileDone() // compile 2 (before the write) ends
  await vi.advanceTimersByTimeAsync(200)
  await vi.advanceTimersByTimeAsync(700)
  runs[1]?.done(false) // nothing new to write: compile 2 did not have the new types.ts
  // The compiler only now notices routes/types.ts (it watches slowly on a busy machine).
  await vi.advanceTimersByTimeAsync(400)
  planner.compileStarted()
  await vi.advanceTimersByTimeAsync(500)
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[2]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})

test('when the compiler never runs for the new routes/types.ts, the app restarts anyway', async () => {
  const { runs, planner } = setup()
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  planner.compileStarted() // started before the write, so it may not have the new file
  await vi.advanceTimersByTimeAsync(100)
  writeTypes(runs[0] as never)
  await vi.advanceTimersByTimeAsync(100)
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[1]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})

test('a new compile cancels the restart of the one before', async () => {
  const { runs, planner } = setup()
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(100)
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  expect(runs).toHaveLength(1)
  runs[0]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})

test('CI: a compile that changes nothing (a folder made next to the app) does not restart', async () => {
  // GitHub's log: the save, route:types writes, the compile with it, one restart; then, 1.2 s
  // after the app runs, another test makes a folder next to the app, and the compiler (which
  // watches there for a node_modules folder) compiles again, writing nothing new to dist/.
  const { runs, planner } = setup()
  compileWithChanges(planner) // the save
  await vi.advanceTimersByTimeAsync(200)
  writeTypes(runs[0] as never)
  await vi.advanceTimersByTimeAsync(1)
  compileWithChanges(planner) // routes/types.ts
  await vi.advanceTimersByTimeAsync(200)
  runs[1]?.done(false)
  await vi.advanceTimersByTimeAsync(1500)
  expect(restarts).toBe(1)
  planner.compileStarted()
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[2]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
  // A real change after that restarts again.
  compileWithChanges(planner)
  await vi.advanceTimersByTimeAsync(200)
  runs[3]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(2)
})

test('the fallback restart and a late compile with nothing new: one restart', async () => {
  const { runs, planner } = setup()
  compileWithChanges(planner)
  await vi.advanceTimersByTimeAsync(200)
  planner.compileStarted() // started before the write
  await vi.advanceTimersByTimeAsync(100)
  writeTypes(runs[0] as never)
  await vi.advanceTimersByTimeAsync(100)
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[1]?.done(false)
  await vi.advanceTimersByTimeAsync(3500) // the fallback restarts
  expect(restarts).toBe(1)
  planner.compileStarted() // the compiler notices routes/types.ts very late; it had the file
  planner.compileDone()
  await vi.advanceTimersByTimeAsync(200)
  runs[2]?.done(false)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(restarts).toBe(1)
})
