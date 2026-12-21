/** The built-in `marg` commands, for `marg list`, `marg help` and `marg <command> --help`. */
import { useColors } from '../console/console.js'

export interface BuiltInCommand {
  readonly name: string
  /** What follows the name: `<name> [options]`. */
  readonly usage?: string
  readonly description: string
  /** `[flag, what it does]` for `--help`. */
  readonly options?: readonly (readonly [string, string])[]
}

const force: readonly [string, string] = ['--force', 'write over files that are there already']
const productionForce: readonly [string, string] = ['--force', 'no questions (also in production)']

export const builtInCommands: readonly BuiltInCommand[] = [
  {
    name: 'new',
    usage: '<name> [options]',
    description: 'Create a new app in the folder <name>',
    options: [
      ['--git', 'create a git repo with a first commit'],
      ['--no-install', 'do not install the packages'],
      ['--database=<driver>', 'sqlite (default), pgsql, mysql or mariadb'],
      ['--auth=<kit>', 'api (default): register, login, tokens as app code; none: core only'],
      ['--frontend=<kit>', 'react (default): React + Vite + Tailwind; none: an API only'],
    ],
  },
  { name: 'dev', description: 'Run the app and Vite on one URL, with hot reload' },
  { name: 'serve', description: 'Run the app (backend only); restart on changes' },
  { name: 'build', description: 'Build for production: dist/ (and public/build/)' },
  { name: 'start', description: 'Run the built app (production)' },
  {
    name: 'test',
    usage: '[<filter>] [--watch] [...]',
    description: 'Run the tests in tests/ (Vitest; other options go to it)',
  },
  { name: 'list', description: 'List the commands (yours too)' },
  {
    name: 'key:generate',
    usage: '[--show] [--force]',
    description: 'Set a new APP_KEY in .env (it signs cookies)',
    options: [
      ['--show', 'print a new key, change nothing'],
      ['--force', 'also in production (logs every user out)'],
    ],
  },
  {
    name: 'make:model',
    usage: '<name> [-mfscpR] [--api] [--all] [--parent=<model>]',
    description: 'Create a model in src/models (table: the plural)',
    options: [
      ['-m, --migration', 'a migration that creates the table (and update database/types.ts)'],
      ['-f, --factory', 'a factory'],
      ['-s, --seed', 'a seeder'],
      ['-c, --controller', 'a controller (plain; with --api: the API one)'],
      ['-p, --policy', "a policy, named in the model: Model<'posts', PostPolicy>"],
      ['-R, --requests', 'StorePostRequest and UpdatePostRequest'],
      ['--api', 'an API controller, with requests and a policy'],
      ['-a, --all', 'all of these (-mfscpR --api)'],
      ['--parent=<model>', 'nested under it: /posts/:post/comments, scoped to the post'],
      force,
    ],
  },
  {
    name: 'make:controller',
    usage: '<name> [--resource | --api] [--model=<model>] [--parent=<model>]',
    description: 'Create a controller in src/http/controllers',
    options: [
      ['--resource', 'the 7 resource methods (prints the Route.resource line to add)'],
      ['--api', 'index, store, show, update, destroy (prints the Route.apiResource line)'],
      ['--model=<model>', 'an API controller for the model (makes missing requests + policy)'],
      ['--parent=<model>', 'with --model: nested under it, listing and creating through it'],
      force,
    ],
  },
  {
    name: 'make:request',
    usage: '<name>',
    description: 'Create a request class in src/http/requests',
    options: [force],
  },
  {
    name: 'make:middleware',
    usage: '<name>',
    description: 'Create a middleware class in src/http/middleware',
    options: [force],
  },
  {
    name: 'make:policy',
    usage: '<name> [--model=<model>]',
    description: "Create a policy in src/policies (named in the model's extends line)",
    options: [['--model=<model>', 'the model (default: from the name, PostPolicy → Post)'], force],
  },
  {
    name: 'make:test',
    usage: '<name> [--unit]',
    description: 'Create a test: PostTest → tests/feature/post.test.ts',
    options: [['--unit', 'in tests/unit (no app)'], force],
  },
  {
    name: 'make:command',
    usage: '<name> [--command=<name>]',
    description: 'Create a command in src/console: PrunePosts → posts:prune',
    options: [['--command=<name>', "the command's name, like posts:prune"], force],
  },
  {
    name: 'make:migration',
    usage: '<name> [--create=<table>] [--table=<table>]',
    description: 'Create a migration in database/migrations',
    options: [
      ['--create=<table>', 'a migration that creates the table'],
      ['--table=<table>', 'a migration that changes the table'],
      ['--force', 'write over a migration with the same name'],
    ],
  },
  {
    name: 'make:seeder',
    usage: '<name>',
    description: 'Create a seeder in database/seeders',
    options: [force],
  },
  {
    name: 'make:factory',
    usage: '<name>',
    description: 'Create a factory in database/factories',
    options: [force],
  },
  {
    name: 'stub:publish',
    usage: '[--force]',
    description: 'Copy the make: templates to stubs/ (make: then uses yours)',
    options: [['--force', 'write over stubs that are there already']],
  },
  {
    name: 'migrate',
    usage: '[--seed] [--force]',
    description: 'Run the migrations that have not run yet',
    options: [['--seed', 'then run the seeders'], productionForce],
  },
  { name: 'migrate:status', description: 'Show which migrations ran' },
  {
    name: 'migrate:rollback',
    usage: '[--step=<n>] [--force]',
    description: 'Undo the last batch of migrations',
    options: [['--step=<n>', 'undo the last <n> migrations instead'], productionForce],
  },
  {
    name: 'migrate:fresh',
    usage: '[--seed] [--force]',
    description: 'Drop every table, then run every migration',
    options: [['--seed', 'then run the seeders'], productionForce],
  },
  {
    name: 'db:types',
    usage: '[--check] [--from-database]',
    description: 'Write database/types.ts from the migrations',
    options: [
      ['--check', 'write nothing; fail when the file does not match the migrations'],
      ['--from-database', 'read a live database instead (for raw SQL migrations)'],
    ],
  },
  {
    name: 'db:seed',
    usage: '[<name>] [--force]',
    description: 'Run database/seeders/DatabaseSeeder (or <name>)',
    options: [productionForce],
  },
  {
    name: 'route:list',
    usage: '[--path=<text>] [--method=<method>] [--json]',
    description: 'List every route',
    options: [
      ['--path=<text>', 'only paths that contain <text>'],
      ['--method=<method>', 'only this HTTP method'],
      ['--json', 'as JSON (for scripts and agents)'],
    ],
  },
  {
    name: 'route:types',
    usage: '[--check]',
    description: 'Write routes/types.ts (the route names, for route())',
    options: [['--check', 'write nothing; fail when the file does not match the routes']],
  },
  {
    name: 'auth:prune-tokens',
    usage: '[--hours=24]',
    description: 'Delete API tokens that expired more than <hours> ago',
  },
  {
    name: 'cache:clear',
    usage: '[<store>]',
    description: 'Remove every cache item and lock (default: CACHE_STORE)',
  },
  {
    name: 'cache:prune',
    usage: '[<store>]',
    description: 'Delete expired cache items and locks (database store)',
  },
]

export const builtInNames = [...builtInCommands.map((command) => command.name), 'help']

/** A command in `marg list`. */
export interface ListedCommand {
  readonly name: string
  readonly description: string
}

/**
 * `marg list`: commands without a group first, then each group (`make`, `posts`, …), like
 * Laravel's `artisan list`. The app's commands are in it too.
 */
export function listText(version: string, appCommands: readonly ListedCommand[]): string {
  const all = [...builtInCommands, ...appCommands]
  const width = Math.max(...all.map((command) => command.name.length))
  const color = useColors(process.stdout)
  const green = (text: string) => (color ? `\u001b[32m${text}\u001b[39m` : text)
  const yellow = (text: string) => (color ? `\u001b[33m${text}\u001b[39m` : text)
  const groupOf = (name: string) => (name.includes(':') ? (name.split(':')[0] ?? '') : '')
  const groups = new Map<string, ListedCommand[]>()
  for (const command of [...all].sort((a, b) => a.name.localeCompare(b.name))) {
    const group = groupOf(command.name)
    groups.set(group, [...(groups.get(group) ?? []), command])
  }
  const lines = [
    `Marg ${version}`,
    '',
    `${yellow('Usage:')} marg <command> [options]    (marg <command> --help: its options)`,
  ]
  const order = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a < b ? -1 : 1))
  for (const group of order) {
    lines.push('', group === '' ? yellow('Commands:') : yellow(` ${group}`))
    for (const command of groups.get(group) ?? []) {
      lines.push(`  ${green(command.name.padEnd(width))}  ${command.description}`.trimEnd())
    }
  }
  return lines.join('\n')
}

/** `marg make:model --help`. */
export function builtInHelp(command: BuiltInCommand): string {
  const lines = [
    command.description,
    '',
    'Usage:',
    `  marg ${command.name}${command.usage === undefined ? '' : ` ${command.usage}`}`,
  ]
  if (command.options !== undefined && command.options.length > 0) {
    const width = Math.max(...command.options.map(([flag]) => flag.length))
    lines.push('', 'Options:')
    for (const [flag, text] of command.options) lines.push(`  ${flag.padEnd(width)}  ${text}`)
  }
  return lines.join('\n')
}
