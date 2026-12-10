import { createWriteStream, mkdirSync, readdirSync, rmSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'

/** The daily files' folder, relative to the app folder (like Laravel's `storage/logs`). */
export const logFolder = join('storage', 'logs')

/** `marg-2026-12-10.log` */
const fileName = /^marg-(\d{4}-\d{2}-\d{2})\.log$/

/**
 * The `daily` channel: one file per day, `storage/logs/marg-2026-12-10.log`, keeping the last
 * `days` files (`LOG_DAILY_DAYS`). Writes are buffered, so logging never blocks the app.
 */
export class DailyFile {
  readonly colors = undefined
  private readonly folder: string
  private stream: WriteStream | undefined
  private date: string | undefined

  constructor(
    appFolder: string,
    private readonly days: number,
  ) {
    this.folder = join(appFolder, logFolder)
  }

  write(line: string) {
    const today = localDate(new Date())
    if (this.stream === undefined || today !== this.date) this.open(today)
    this.stream?.write(line)
  }

  /** The file of a day. */
  fileFor(date: Date) {
    return join(this.folder, `marg-${localDate(date)}.log`)
  }

  async close() {
    const stream = this.stream
    this.stream = undefined
    if (stream !== undefined) await new Promise<void>((done) => stream.end(done))
  }

  private open(today: string) {
    void this.close()
    mkdirSync(this.folder, { recursive: true })
    this.date = today
    const stream = createWriteStream(join(this.folder, `marg-${today}.log`), { flags: 'a' })
    // A full disk or a removed folder must not crash the app.
    stream.on('error', (error) => {
      console.error(`Marg cannot write the log file: ${error.message}`)
    })
    this.stream = stream
    this.removeOldFiles(`marg-${today}.log`)
  }

  /** Keeps the newest `days` files (today's counts, even before the stream has made it). */
  private removeOldFiles(todaysFile: string) {
    const names = new Set(readdirSync(this.folder).filter((name) => fileName.test(name)))
    names.add(todaysFile)
    const files = [...names].sort().reverse()
    for (const old of files.slice(this.days)) rmSync(join(this.folder, old), { force: true })
  }
}

/** `2026-12-10`, in local time. */
function localDate(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}
