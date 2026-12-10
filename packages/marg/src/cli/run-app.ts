/**
 * Runs one app process for `marg serve` and `marg dev`: `node run-app.js <app>/dist/bootstrap/app.js`.
 * They start it again after each compile.
 */
import { runApp } from './start.js'

const bootstrapFile = process.argv[2]
if (bootstrapFile === undefined) {
  throw new Error('Usage: node run-app.js <path to dist/bootstrap/app.js>')
}

// `marg dev` sets MARG_DEV_URL (its own URL, in front of the app and Vite): the app then listens
// on a free local port, and says which one.
const devUrl = process.env.MARG_DEV_URL
const app = await runApp(
  bootstrapFile,
  devUrl === undefined ? {} : { port: 0, host: '127.0.0.1', frontend: 'vite' },
  devUrl,
)
if (app !== undefined && process.send !== undefined) {
  process.send({ listening: Number(new URL(app.url).port) })
  // The message channel must not keep the process alive once Nest has closed.
  process.channel?.unref()
}
