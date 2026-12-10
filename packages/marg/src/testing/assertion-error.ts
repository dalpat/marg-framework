/** Lines of marg/testing's own files in a stack (the source, or the built package). */
const ownFrame = /[\\/]marg[\\/](?:src|dist)[\\/]testing[\\/]/

/** Leaves marg/testing's own lines out of the error's stack, so it starts at the test's line. */
export function withoutOwnFrames<E extends Error>(error: E): E {
  if (error.stack !== undefined) {
    const lines = error.stack.split('\n')
    error.stack = lines.filter((line) => !(/^\s+at /.test(line) && ownFrame.test(line))).join('\n')
  }
  return error
}

/** A failed check. Its stack starts at the test's line, not inside marg/testing. */
export function assertionError(message: string): Error {
  const error = new Error(message)
  error.name = 'AssertionError'
  return withoutOwnFrames(error)
}

/** Runs a Vitest `expect` check; a failure's stack starts at the test's line. */
export function check(run: () => void): void {
  try {
    run()
  } catch (error) {
    throw error instanceof Error ? withoutOwnFrames(error) : error
  }
}
