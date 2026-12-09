# Spike: Kysely tests (throwaway)

Results are written up in [docs/research/KYSELY.md](../../docs/research/KYSELY.md).

```bash
npm install
./run-types.sh          # Test 1: type-check speed, 4 schema sizes, TS 7 vs TS 5.9
./run-kinds.sh          # Test 1b: which query shape is slow (1000 tables, TS 7)
node sqlite-alter.mjs   # Test 2: which table changes work on SQLite + table rebuild
node verify-alter.mjs   # Test 2b: double-checks the surprising SQLite results
```

- `gen-types.mjs` generates the fake schemas and queries into `cases/` (safe to delete).
- This folder is not part of the framework. Delete it when no longer needed.
