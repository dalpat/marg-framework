# Changesets

Each change that users will notice gets a changeset: a small file here that says the bump
(`patch`, `minor`, `major`) and one line for the changelog.

```bash
pnpm changeset          # add one (pick `marg`, the bump, write the line)
pnpm changeset status   # what the next release holds
```

- While Marg is `0.x`: `minor` for breaking changes, `patch` for the rest.
- Releasing is done by CI (`.github/workflows/release.yml`): it opens a "Version Packages" pull
  request; merging it publishes to npm.
- More: https://changesets.dev
