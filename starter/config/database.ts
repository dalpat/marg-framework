import { defineConfig } from 'marg/core'

// The database. Switching is one line in .env: DB_CONNECTION=sqlite, pgsql, mysql or mariadb.
// Give the server either as one DATABASE_URL (it wins when set) or as the DB_* parts.
// TLS: DB_SSLMODE, or ?sslmode=require (verify-ca, verify-full) in DATABASE_URL.
export default defineConfig((env) => ({
  /** The connection below that the app uses. */
  default: env.string('DB_CONNECTION', 'sqlite'),

  connections: {
    sqlite: {
      driver: 'sqlite',
      url: env.string('DATABASE_URL'),
      database: env.string('DB_DATABASE', 'database/database.sqlite'),
      foreignKeys: env.boolean('DB_FOREIGN_KEYS', true),
    },

    pgsql: {
      driver: 'pgsql',
      url: env.string('DATABASE_URL'),
      host: env.string('DB_HOST', '127.0.0.1'),
      port: env.integer('DB_PORT', 5432),
      database: env.string('DB_DATABASE', 'marg'),
      username: env.string('DB_USERNAME', 'root'),
      password: env.string('DB_PASSWORD', ''),
      // TLS: require, verify-ca or verify-full (with the CA file). Not set: none.
      sslmode: env.string('DB_SSLMODE'),
      sslrootcert: env.string('DB_SSLROOTCERT'),
    },

    mysql: {
      driver: 'mysql',
      url: env.string('DATABASE_URL'),
      host: env.string('DB_HOST', '127.0.0.1'),
      port: env.integer('DB_PORT', 3306),
      database: env.string('DB_DATABASE', 'marg'),
      username: env.string('DB_USERNAME', 'root'),
      password: env.string('DB_PASSWORD', ''),
      // TLS: require, verify-ca or verify-full (with the CA file). Not set: none.
      sslmode: env.string('DB_SSLMODE'),
      sslrootcert: env.string('DB_SSLROOTCERT'),
    },

    mariadb: {
      driver: 'mariadb',
      url: env.string('DATABASE_URL'),
      host: env.string('DB_HOST', '127.0.0.1'),
      port: env.integer('DB_PORT', 3306),
      database: env.string('DB_DATABASE', 'marg'),
      username: env.string('DB_USERNAME', 'root'),
      password: env.string('DB_PASSWORD', ''),
      // TLS: require, verify-ca or verify-full (with the CA file). Not set: none.
      sslmode: env.string('DB_SSLMODE'),
      sslrootcert: env.string('DB_SSLROOTCERT'),
    },
  },
}))
