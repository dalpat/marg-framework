/**
 * Typed readers for `.env` values. Config files get them as the `env` argument of `defineConfig`.
 *
 * Each reader returns the default when the variable is not set (or set to an empty string), and
 * `undefined` when there is no default. A value that does not fit (like `PORT=abc` for
 * `env.integer('PORT')`) is noted as a problem, and the app does not start.
 */
export interface Env {
  /** Text, as it is: `env.string('APP_NAME', 'Marg')`. */
  string(name: string): string | undefined
  string(name: string, defaultValue: string): string

  /** A whole number: `env.integer('PORT', 3000)`. */
  integer(name: string): number | undefined
  integer(name: string, defaultValue: number): number

  /** Any number, like `0.5`: `env.number('SAMPLE_RATE', 1)`. */
  number(name: string): number | undefined
  number(name: string, defaultValue: number): number

  /** `true` or `false` (also `1` or `0`): `env.boolean('APP_DEBUG', false)`. */
  boolean(name: string): boolean | undefined
  boolean(name: string, defaultValue: boolean): boolean

  /** A comma separated list: `CORS_ORIGINS=a.com,b.com` gives `['a.com', 'b.com']`. */
  list(name: string): string[] | undefined
  list(name: string, defaultValue: readonly string[]): string[]

  /** Text that must be set: the app does not start without it. `env.require('STRIPE_KEY')`. */
  require(name: string): string
}

/** The environment variables to read: `process.env` after `.env` was loaded. */
export type EnvironmentVariables = Readonly<Record<string, string | undefined>>

/**
 * Makes the `env` argument for one config file. Problems (bad or missing values) are added to
 * `problems`, so the caller can report all of them at once.
 */
export function createEnv(variables: EnvironmentVariables, problems: string[]): Env {
  /** The value of the variable, or `undefined` when it is not set or empty. */
  const read = (name: string) => {
    const value = variables[name]
    return value === undefined || value === '' ? undefined : value
  }

  /** Reads and converts a value. `convert` returns `undefined` when the value does not fit. */
  function typed<Value>(
    name: string,
    defaultValue: Value | undefined,
    expected: string,
    convert: (value: string) => Value | undefined,
  ) {
    const value = read(name)
    if (value === undefined) return defaultValue
    const converted = convert(value)
    if (converted === undefined) {
      problems.push(`${name} must be ${expected}, got '${value}'`)
      return defaultValue
    }
    return converted
  }

  // One implementation per reader; the overloads above give the precise return types.
  const env = {
    string: (name: string, defaultValue?: string) => read(name) ?? defaultValue,

    integer: (name: string, defaultValue?: number) =>
      typed(name, defaultValue, 'an integer', (value) => {
        const number = Number(value)
        return /^\s*[+-]?\d+\s*$/.test(value) && Number.isSafeInteger(number) ? number : undefined
      }),

    number: (name: string, defaultValue?: number) =>
      typed(name, defaultValue, 'a number', (value) => {
        const number = Number(value)
        return value.trim() !== '' && Number.isFinite(number) ? number : undefined
      }),

    boolean: (name: string, defaultValue?: boolean) =>
      typed(name, defaultValue, 'true or false', (value) =>
        booleanValues.get(value.trim().toLowerCase()),
      ),

    list: (name: string, defaultValue?: readonly string[]) => {
      const value = read(name)
      if (value === undefined) return defaultValue === undefined ? undefined : [...defaultValue]
      return value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
    },

    require: (name: string) => {
      const value = read(name)
      if (value === undefined) problems.push(`${name} is required`)
      return value ?? ''
    },
  }
  return env as Env
}

const booleanValues = new Map([
  ['true', true],
  ['1', true],
  ['false', false],
  ['0', false],
])
