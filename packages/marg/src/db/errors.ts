/**
 * A database problem the user can fix (bad config, a server that is not running, a missing
 * database, a migration mistake). The CLI and `marg serve` show only the message, without a stack
 * trace: it says what went wrong and what to do.
 */
export class DatabaseError extends Error {
  override readonly name: string = 'DatabaseError'
}

/** `config/database.ts` or the `DB_*` / `DATABASE_URL` values in `.env` have a problem. */
export class DatabaseConfigError extends DatabaseError {
  override readonly name = 'DatabaseConfigError'

  constructor(readonly problems: readonly string[]) {
    const count = problems.length === 1 ? 'a problem' : `${problems.length} problems`
    super(
      [
        `The database config has ${count}.`,
        ...problems.map((problem) => `  - ${problem}`),
        'Set the values in .env (or as environment variables), or fix config/database.ts.',
      ].join('\n'),
    )
  }
}

/** The database server can't be reached, or it refused the login. */
export class DatabaseConnectionError extends DatabaseError {
  override readonly name = 'DatabaseConnectionError'
}

/** The database (or the SQLite file) does not exist yet. `marg migrate` offers to create it. */
export class MissingDatabaseError extends DatabaseError {
  override readonly name = 'MissingDatabaseError'

  /** `what`: like "The SQLite database file database/database.sqlite". */
  constructor(readonly what: string) {
    super(`${what} does not exist yet. Run \`marg migrate\` to create it.`)
  }
}

/** A migration file is wrong, or a table change can't be done. */
export class MigrationError extends DatabaseError {
  override readonly name = 'MigrationError'
}
