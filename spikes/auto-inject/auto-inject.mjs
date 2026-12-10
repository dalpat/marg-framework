// Spike: find constructor parameter types in TypeScript source, so Nest can inject without @Injectable().
// buildManifest() reads source (dev + `marg build`); applyManifest() only imports and sets metadata (production).
import 'reflect-metadata'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseSync } from 'oxc-parser'

/** Lists .ts files under a folder (skips .d.ts). */
export function sourceFiles(srcDir) {
  return readdirSync(srcDir, { recursive: true })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .map((f) => join(srcDir, f))
}

/**
 * Reads every source file and returns, per class with constructor parameters, which class each
 * parameter needs: [{ file, exportName, params: [{ file, exportName }] }]. Paths are relative to srcDir.
 */
export function buildManifest(srcDir) {
  const entries = []
  const problems = []
  for (const file of sourceFiles(srcDir)) {
    const code = readFileSync(file, 'utf8')
    const { program, errors } = parseSync(file, code)
    if (errors.length) problems.push(`${rel(srcDir, file)}: parse error ${errors[0].message}`)

    // local name -> where it comes from
    const imports = new Map()
    for (const node of program.body) {
      if (node.type !== 'ImportDeclaration') continue
      for (const spec of node.specifiers) {
        imports.set(spec.local.name, {
          file: resolveImport(srcDir, file, node.source.value),
          exportName: spec.type === 'ImportDefaultSpecifier' ? 'default' : (spec.imported?.name ?? spec.local.name),
        })
      }
    }
    // classes declared in this file (for same-file dependencies)
    const localClasses = new Map()
    for (const node of program.body) {
      const decl = node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' ? node.declaration : node
      if (decl?.type === 'ClassDeclaration' && decl.id) {
        localClasses.set(decl.id.name, node.type === 'ExportDefaultDeclaration' ? 'default' : decl.id.name)
      }
    }

    for (const node of program.body) {
      const isDefault = node.type === 'ExportDefaultDeclaration'
      if (node.type !== 'ExportNamedDeclaration' && !isDefault) continue
      const cls = node.declaration
      if (cls?.type !== 'ClassDeclaration') continue
      const ctor = cls.body.body.find((m) => m.type === 'MethodDefinition' && m.kind === 'constructor')
      if (!ctor || ctor.value.params.length === 0) continue

      const className = cls.id?.name ?? 'default'
      const params = []
      for (const p of ctor.value.params) {
        const target = p.type === 'TSParameterProperty' ? p.parameter : p
        const type = target.typeAnnotation?.typeAnnotation
        const where = `${rel(srcDir, file)}: ${className} constructor parameter '${target.name ?? '?'}'`
        if (type?.type !== 'TSTypeReference' || type.typeName.type !== 'Identifier') {
          problems.push(`${where} needs a class type (got ${type ? type.type : 'no type'})`)
          params.push(null)
          continue
        }
        const name = type.typeName.name
        const source = imports.get(name) ?? (localClasses.has(name) ? { file, exportName: localClasses.get(name) } : undefined)
        if (!source) {
          problems.push(`${where}: Marg can't find where '${name}' comes from`)
          params.push(null)
          continue
        }
        params.push(source.file.startsWith('/')
          ? { file: rel(srcDir, source.file), exportName: source.exportName }
          : { package: source.file, exportName: source.exportName })
      }
      entries.push({ file: rel(srcDir, file), exportName: isDefault ? 'default' : className, params })
    }
  }
  return { entries, problems }
}

/** Imports the compiled classes and sets `design:paramtypes`, which is what Nest reads. */
export async function applyManifest(manifest, distDir) {
  const load = async (file, exportName) => {
    const mod = await import(pathToFileURL(join(distDir, file.replace(/\.ts$/, '.js'))).href)
    const value = mod[exportName]
    if (typeof value !== 'function') throw new Error(`${file} has no class export '${exportName}'`)
    return value
  }
  const classes = []
  for (const entry of manifest.entries) {
    const cls = await load(entry.file, entry.exportName)
    const types = []
    for (const p of entry.params) {
      if (!p) types.push(undefined)
      else if (p.package) types.push((await import(p.package))[p.exportName])
      else types.push(await load(p.file, p.exportName))
    }
    // Only fill in what TypeScript did not already record (a class with @Injectable() keeps its own).
    if (!Reflect.hasOwnMetadata('design:paramtypes', cls)) {
      Reflect.defineMetadata('design:paramtypes', types, cls)
    }
    classes.push(cls)
  }
  return classes
}

function resolveImport(srcDir, fromFile, spec) {
  if (!spec.startsWith('.')) return spec // a package: not an app class
  return resolve(dirname(fromFile), spec).replace(/\.js$/, '.ts')
}

function rel(srcDir, file) {
  return file.startsWith('/') ? relative(srcDir, file) : file
}
