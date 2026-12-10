// Spike runner. Usage:
//   node run.mjs dev        read source, apply, start Nest, call the route
//   node run.mjs build      read source, save manifest.json
//   node run.mjs prod       load manifest.json only (no parser), start Nest, call the route
import 'reflect-metadata'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Controller, Get, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import { applyManifest, buildManifest } from './auto-inject.mjs'

const mode = process.argv[2] ?? 'dev'
const src = join(import.meta.dirname, 'app/src')
const dist = join(import.meta.dirname, 'app/dist')
const manifestFile = join(import.meta.dirname, 'manifest.json')

let manifest
if (mode === 'prod') {
  manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
} else {
  const t = performance.now()
  manifest = buildManifest(src)
  console.log(`read source in ${(performance.now() - t).toFixed(1)} ms; problems: ${JSON.stringify(manifest.problems)}`)
  if (mode === 'build') {
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
    console.log('saved manifest.json')
    process.exit(0)
  }
}

const classes = await applyManifest(manifest, dist)
const byName = Object.fromEntries(classes.map((c) => [c.name, c]))
const { PostController } = await import(join(dist, 'http/controllers/PostController.js'))
const { Clock } = await import(join(dist, 'services/Clock.js'))
const { default: Mailer } = await import(join(dist, 'services/Mailer.js'))

// What Marg does already: route files -> Nest decorators, folders -> one module (no @Injectable anywhere).
Controller('posts')(PostController)
Get()(PostController.prototype, 'index', Object.getOwnPropertyDescriptor(PostController.prototype, 'index'))
class AppModule {}
Module({ controllers: [PostController], providers: [byName.PostService, Clock, Mailer] })(AppModule)

const app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false })
await app.listen(0)
const url = `http://localhost:${app.getHttpServer().address().port}/posts`
console.log(`${mode}: GET /posts ->`, await (await fetch(url)).text())
await app.close()
