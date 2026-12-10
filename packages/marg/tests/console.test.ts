/**
 * `marg/console` on its own: the typed builders, reading the command line (bad input: exit code
 * 2), `--help`, the output helpers, questions with `-n`, and exit codes. The app is a fake here;
 * cli-app-commands.test.ts runs real commands in a real app.
 */
import { PassThrough } from 'node:stream'
import { argument, type Console, command, option } from 'marg/console'
import { describe, expect, expectTypeOf, test } from 'vitest'
import type { ConsoleStreams } from '../src/console/console.js'
import { parseInput } from '../src/console/parse.js'
import { commandHelp, runCommand } from '../src/console/run.js'

/** Streams that keep what is written, and a stdin that is (or is not) a terminal. */
function fakeStreams(terminal = false) {
  const out: string[] = []
  const err: string[] = []
  const writer = (into: string[]) =>
    Object.assign(new PassThrough(), { isTTY: false }).on('data', (chunk: Buffer) => {
      into.push(chunk.toString())
    })
  const stdin = Object.assign(new PassThrough(), { isTTY: terminal })
  const streams: ConsoleStreams = { stdout: writer(out), stderr: writer(err), stdin }
  return { streams, stdin, out: () => out.join(''), err: () => err.join('') }
}

/** A fake app: records that it started and stopped. */
function fakeApp(services: Map<unknown, object> = new Map()) {
  const events: string[] = []
  return {
    events,
    boot: async (inject: readonly unknown[]) => {
      events.push(`boot:${inject.length}`)
      return {
        get: (service: unknown) => services.get(service) as object,
        close: async () => {
          events.push('close')
        },
      }
    },
  }
}

const prune = command('posts:prune', {
  description: 'Delete old drafts',
  arguments: {
    status: argument.string().default('draft').description('which posts'),
    ids: argument.list(),
  },
  options: {
    days: option.number().default(30).short('d').description('keep this many days'),
    dryRun: option.boolean(),
    tag: option.list(),
    queue: option.string(),
  },
  handle(input) {
    return input.days > 1000 ? 3 : undefined
  },
})

describe('typed input', () => {
  test('handle() gets typed values: defaults remove undefined, booleans and lists are never undefined', () => {
    command('types:check', {
      arguments: { user: argument.number().required(), note: argument.string() },
      options: {
        days: option.number().default(30),
        force: option.boolean(),
        tags: option.list(),
        queue: option.string(),
        limit: option.number().required(),
      },
      handle(input, console) {
        expectTypeOf(input).toEqualTypeOf<{
          user: number
          note: string | undefined
          days: number
          force: boolean
          tags: string[]
          queue: string | undefined
          limit: number
        }>()
        expectTypeOf(console).toEqualTypeOf<Console>()
      },
    })
    // handle() may end without a return (exit code 0), or return an exit code; not text.
    command('types:result', {
      options: { dryRun: option.boolean() },
      async handle({ dryRun }, console) {
        if (dryRun) return console.info('dry run')
        if (!(await console.confirm('Sure?'))) return 1
      },
    })
    // @ts-expect-error a string is not an exit code
    command('types:wrong', { handle: () => 'done' })
    command('types:services', {
      inject: { clock: Date },
      handle(_input, _console, services) {
        expectTypeOf(services.clock).toEqualTypeOf<Date>()
      },
    })
  })

  test('reads values, defaults, short names, kebab-case flags, lists and --no-', () => {
    expect(parseInput(prune, []).input).toEqual({
      status: 'draft',
      ids: [],
      days: 30,
      dryRun: false,
      tag: [],
      queue: undefined,
    })
    expect(
      parseInput(prune, [
        'published',
        '1',
        '2',
        '--days=90',
        '--dry-run',
        '--tag=a',
        '--tag',
        'b,c',
        '--queue',
        'low',
      ]).input,
    ).toEqual({
      status: 'published',
      ids: ['1', '2'],
      days: 90,
      dryRun: true,
      tag: ['a', 'b', 'c'],
      queue: 'low',
    })
    expect(parseInput(prune, ['-d', '7']).input.days).toBe(7)
    expect(parseInput(prune, ['-d7']).input.days).toBe(7)
    expect(parseInput(prune, ['-d=7']).input.days).toBe(7)
    expect(parseInput(prune, ['--dry-run', '--no-dry-run']).input.dryRun).toBe(false)
    expect(parseInput(prune, ['--', '--days']).input.status).toBe('--days')
    expect(parseInput(prune, ['-n']).noInteraction).toBe(true)
    expect(parseInput(prune, ['--no-interaction']).noInteraction).toBe(true)
    expect(parseInput(prune, ['--help']).help).toBe(true)
  })

  test.each([
    [['--days=abc'], "The option --days must be a number, got 'abc'."],
    [['--days'], 'The option --days needs a value, like --days=…'],
    [['--days=1', '--days=2'], 'The option --days was given more than once.'],
    [['--nope'], 'Unknown option --nope. Options: --days, --dry-run, --tag, --queue'],
    [['-x'], 'Unknown option -x.'],
    [['--dry-run=maybe'], 'The option --dry-run is on or off'],
  ])('bad input %j: %s', (args, message) => {
    expect(() => parseInput(prune, args)).toThrow(message)
  })

  test('required values, too many arguments', () => {
    const show = command('users:show', {
      arguments: { user: argument.number().required() },
      options: { format: option.string().required() },
      handle() {},
    })
    expect(() => parseInput(show, ['--format=json'])).toThrow('The argument <user> is required.')
    expect(() => parseInput(show, ['1'])).toThrow('The option --format is required.')
    expect(() => parseInput(show, ['x', '--format=json'])).toThrow(
      "The argument <user> must be a number, got 'x'.",
    )
    expect(() => parseInput(show, ['1', '2', '--format=json'])).toThrow(
      'Too many arguments: 2 (users:show takes <user>)',
    )
  })

  test('command() checks the name and the parameters', () => {
    expect(() => command('Posts Prune', { handle() {} })).toThrow(
      "'Posts Prune' cannot be a command name",
    )
    expect(() =>
      command('a:b', {
        arguments: { rest: argument.list(), last: argument.string() },
        handle() {},
      }),
    ).toThrow('must come last')
    expect(() =>
      command('a:b', {
        arguments: { a: argument.string(), b: argument.string().required() },
        handle() {},
      }),
    ).toThrow('a required argument cannot come after an optional one')
    expect(() =>
      command('a:b', {
        arguments: { x: argument.string() },
        options: { x: option.string() },
        handle() {},
      }),
    ).toThrow("'x' is both an argument and an option")
    expect(() =>
      command('a:b', {
        options: { a: option.boolean().short('f'), b: option.boolean().short('f') },
        handle() {},
      }),
    ).toThrow("'-f' is the short name of both 'a' and 'b'")
    expect(() => option.boolean().short('n')).toThrow('not n or h')
  })
})

describe('running', () => {
  test('--help shows the usage, arguments and options, without starting the app', async () => {
    const io = fakeStreams()
    const app = fakeApp()
    expect(await runCommand(prune, ['--help'], { boot: app.boot, streams: io.streams })).toBe(0)
    expect(app.events).toEqual([])
    expect(io.out()).toBe(`${commandHelp(prune)}\n`)
    expect(commandHelp(prune)).toBe(`Delete old drafts

Usage:
  marg posts:prune [options] [<status>] [<ids>...]

Arguments:
  status  which posts (default: draft)
  ids     (many values)

Options:
  -d, --days=<number>   keep this many days (default: 30)
      --dry-run
      --tag=<value>     (many values)
      --queue=<string>
  -n, --no-interaction  ask no questions (use the defaults)
  -h, --help            show this help`)
  })

  test('bad input is exit code 2, before the app starts', async () => {
    const io = fakeStreams()
    const app = fakeApp()
    expect(await runCommand(prune, ['--days=abc'], { boot: app.boot, streams: io.streams })).toBe(2)
    expect(app.events).toEqual([])
    expect(io.err()).toBe(
      "The option --days must be a number, got 'abc'.\n" +
        'Run `marg posts:prune --help` to see what it takes.\n',
    )
  })

  test('exit codes: nothing is 0, a number is that number, a thrown error is 1', async () => {
    const io = fakeStreams()
    const app = fakeApp()
    expect(await runCommand(prune, [], { boot: app.boot, streams: io.streams })).toBe(0)
    expect(await runCommand(prune, ['--days=5000'], { boot: app.boot, streams: io.streams })).toBe(
      3,
    )
    const failing = command('fail:now', {
      handle() {
        throw new Error('The disk is full')
      },
    })
    expect(await runCommand(failing, [], { boot: app.boot, streams: io.streams })).toBe(1)
    expect(io.err()).toMatch(/^Error: The disk is full\n {2}at .*console\.test\.ts/)
    // The app is stopped after each run, also after an error.
    expect(app.events).toEqual(['boot:0', 'close', 'boot:0', 'close', 'boot:0', 'close'])
  })

  test('inject: handle() gets the services the app made', async () => {
    class Greeter {
      greet(name: string) {
        return `Hello ${name}`
      }
    }
    const io = fakeStreams()
    const app = fakeApp(new Map([[Greeter, new Greeter()]]))
    const greet = command('greet', {
      arguments: { name: argument.string().required() },
      inject: { greeter: Greeter },
      handle({ name }, console, { greeter }) {
        console.line(greeter.greet(name))
      },
    })
    expect(await runCommand(greet, ['Ada'], { boot: app.boot, streams: io.streams })).toBe(0)
    expect(io.out()).toBe('Hello Ada\n')
    expect(app.events).toEqual(['boot:1', 'close'])
  })

  test('output: info, success, line, table to stdout; warn and error to stderr', async () => {
    const io = fakeStreams()
    const show = command('show:all', {
      handle(_input, console) {
        console.info('info')
        console.success('success')
        console.warn('warn')
        console.error('error')
        console.line('line')
        console.newLine()
        console.table(
          ['Id', 'Title'],
          [
            [1, 'Hello'],
            [22, null],
          ],
        )
      },
    })
    expect(await runCommand(show, [], { boot: fakeApp().boot, streams: io.streams })).toBe(0)
    expect(io.out()).toBe('info\nsuccess\nline\n\n  Id  Title\n  --  -----\n  1   Hello\n  22\n')
    expect(io.err()).toBe('warn\nerror\n')
  })
})

describe('questions', () => {
  const asking = command('ask:all', {
    async handle(_input, console) {
      const name = await console.ask('Your name?', { default: 'Ada' })
      const sure = await console.confirm('Sure?', true)
      const store = await console.choice('Which store?', ['database', 'redis'], 'redis')
      console.line(`${name} ${sure} ${store}`)
    },
  })

  test('-n (or no terminal) takes the defaults', async () => {
    for (const [args, terminal] of [
      [['-n'], true],
      [[], false],
    ] as const) {
      const io = fakeStreams(terminal)
      expect(await runCommand(asking, args, { boot: fakeApp().boot, streams: io.streams })).toBe(0)
      expect(io.out()).toBe('Ada true redis\n')
    }
  })

  test('a question with no default stops the command when questions are off', async () => {
    const secret = command('ask:secret', {
      async handle(_input, console) {
        await console.secret('API key?')
      },
    })
    const io = fakeStreams()
    expect(await runCommand(secret, ['-n'], { boot: fakeApp().boot, streams: io.streams })).toBe(1)
    expect(io.err()).toContain('The command asks "API key?", but questions are off')
  })

  test('on a terminal it asks, and checks the answers', async () => {
    const io = fakeStreams(true)
    const running = runCommand(asking, [], { boot: fakeApp().boot, streams: io.streams })
    const type = async (text: string) => {
      await new Promise((done) => setTimeout(done, 20))
      io.stdin.write(`${text}\n`)
    }
    await type('Grace')
    await type('maybe')
    await type('no')
    await type('1')
    expect(await running).toBe(0)
    expect(io.out()).toContain('Grace false database\n')
    expect(io.err()).toBe('Please answer yes or no.\n')
  })
})
