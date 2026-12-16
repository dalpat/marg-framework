// The `marg` installer command (launcher/, Rust) always has the version of the marg npm package.
// Runs after `changeset version`, which only changes packages/marg/package.json.
import { readFileSync, writeFileSync } from 'node:fs'

const root = new URL('..', import.meta.url)
const { version } = JSON.parse(readFileSync(new URL('packages/marg/package.json', root), 'utf8'))
const cargoFile = new URL('launcher/Cargo.toml', root)
const cargo = readFileSync(cargoFile, 'utf8')
const updated = cargo.replace(/^version = ".*"$/m, `version = "${version}"`)
if (updated !== cargo) {
  writeFileSync(cargoFile, updated)
  console.log(`launcher/Cargo.toml: version ${version}`)
}
