// `pnpm release`: releases a new version of Marg from this terminal.
//
// 1. Checks: on main, nothing uncommitted, up to date with GitHub, changesets waiting.
// 2. Runs lint, build and tests.
// 3. Bumps the version from the changesets (`pnpm version-packages`: changelog, launcher/).
// 4. Commits "Release vX.Y.Z", tags vX.Y.Z and pushes both.
//
// The tag starts GitHub: release.yml builds the installer release (the `marg` file for every
// system, install.sh, marg-X.Y.Z.tgz) and npm-release.yml publishes to npm.
//
// `pnpm release --check` only runs the checks and prints the next version.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = new URL('..', import.meta.url)
const checkOnly = process.argv.includes('--check')

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function run(command, args) {
  console.log(`\n$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) stop(`\`${command} ${args.join(' ')}\` failed. Nothing was released.`)
}

function stop(message) {
  console.error(`\n  ${message}\n`)
  process.exit(1)
}

function version() {
  return JSON.parse(readFileSync(new URL('packages/marg/package.json', root), 'utf8')).version
}

// 1. Checks
if (git('branch', '--show-current') !== 'main') stop('Release from the main branch.')
if (git('status', '--porcelain') !== '') {
  stop('There are uncommitted changes. Commit or stash them first.')
}
git('fetch', '--quiet', 'origin', 'main')
if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) {
  stop('main is not the same as origin/main. Pull or push first.')
}
const changesets = readdirSync(new URL('.changeset/', root)).filter(
  (file) => file.endsWith('.md') && file !== 'README.md',
)
if (changesets.length === 0) stop('Nothing to release: there are no changesets in .changeset/.')

const statusFolder = mkdtempSync(join(tmpdir(), 'marg-release-'))
const statusFile = join(statusFolder, 'status.json')
run('pnpm', ['exec', 'changeset', 'status', `--output=${statusFile}`])
const next = JSON.parse(readFileSync(statusFile, 'utf8')).releases.find(
  (release) => release.name === 'marg',
)
rmSync(statusFolder, { recursive: true, force: true })
console.log(
  `\nNext version: v${next.newVersion} (${next.type}, from ${changesets.length} changesets)`,
)
if (checkOnly) process.exit(0)

// 2. Lint, build, tests
run('pnpm', ['lint'])
run('pnpm', ['build'])
run('pnpm', ['test'])

// 3. The new version
run('pnpm', ['version-packages'])
const tag = `v${version()}`
if (git('tag', '--list', tag) !== '') stop(`The tag ${tag} already exists.`)

// 4. Commit, tag, push
git('add', '-A')
git('commit', '--quiet', '-m', `Release ${tag}`)
git('tag', '-a', tag, '-m', `Marg ${version()}`)
run('git', ['push', '--atomic', 'origin', 'main', tag])

console.log(`
Released ${tag}. GitHub now builds the installer release and publishes to npm (about 10 minutes):
  https://github.com/dalpat/marg-framework/actions
  https://github.com/dalpat/marg-framework/releases/tag/${tag}`)
