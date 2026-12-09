# Marg

**Marg** (Hindi for "the path, the way") brings the Laravel way of working to [NestJS](https://nestjs.com).
Inspired by Laravel. Built on NestJS. Written in TypeScript.

> Status: early work. Nothing is usable yet.

- [Philosophy](docs/PHILOSOPHY.md): how we think and decide
- [Design](docs/DESIGN.md): what we build

## Working on this repo

Needs Node.js 24+ and pnpm.

```bash
pnpm install
pnpm build       # build all packages (TypeScript 7)
pnpm test        # run tests (Vitest)
pnpm lint        # lint and format check (Biome)
```

## Repo layout

```
packages/   packages/marg: the one published package (imported as marg/http, marg/orm, …)
starter/    the app template used by `marg new` (copied into the package at build time)
docs/       design, philosophy and research
spikes/     throwaway experiments (not part of the framework)
```

## License

MIT
