// Copies the app starter (repo root: starter/) into this package, so `marg new` works offline and
// always matches the installed marg version. npm leaves .gitignore files out of packages, so the
// copy calls it `gitignore`; `marg new` renames it back.
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const source = resolve(import.meta.dirname, '..', '..', '..', 'starter')
const target = resolve(import.meta.dirname, '..', 'starter')

rmSync(target, { recursive: true, force: true })
cpSync(source, target, {
  recursive: true,
  filter: (file) => !['node_modules', 'dist', '.env'].includes(relative(source, file)),
})
if (existsSync(join(target, '.gitignore'))) {
  renameSync(join(target, '.gitignore'), join(target, 'gitignore'))
}
console.log(`Copied the starter to ${relative(process.cwd(), target)}`)
