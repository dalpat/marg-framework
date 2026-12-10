# Spike: inject without @Injectable() (throwaway)

Marg reads constructor parameter types from the TypeScript source and sets `design:paramtypes`
itself, so Nest can inject into plain classes.

```bash
npm install
node node_modules/typescript/bin/tsc -p app
node run.mjs dev     # read source, start Nest, call GET /posts
node run.mjs build   # save manifest.json (what `marg build` would do)
node run.mjs prod    # load manifest.json only, no parser
```

- `auto-inject.mjs`: `buildManifest()` (parse with oxc-parser) and `applyManifest()` (import + set metadata).
- `edge/`: parameters that can't be injected (interface, no type, union) give clear problems.
