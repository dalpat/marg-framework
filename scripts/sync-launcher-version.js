// The `marg` installer command (launcher/, Rust) always has the version of the marg npm package.
// Runs after `changeset version`, which only changes packages/marg/package.json. Cargo.lock
// changes too, because dist builds with `--locked`.
import { readFileSync, writeFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const { version } = JSON.parse(readFileSync(new URL('packages/marg/package.json', root), 'utf8'))

const files = [
  ['launcher/Cargo.toml', /^version = ".*"$/m, `version = "${version}"`],
  ['Cargo.lock', /^(name = "marg"\nversion = )".*"$/m, `$1"${version}"`],
]
for (const [file, pattern, replacement] of files) {
  const url = new URL(file, root)
  const text = readFileSync(url, 'utf8')
  const updated = text.replace(pattern, replacement)
  if (updated !== text) {
    writeFileSync(url, updated)
    console.log(`${file}: version ${version}`)
  }
}
