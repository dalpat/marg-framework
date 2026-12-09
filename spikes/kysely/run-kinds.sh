#!/usr/bin/env bash
# Test 1b: on the xlarge schema (1000 tables x 30 cols), which query shape costs the most type-check time?
set -euo pipefail
cd "$(dirname "$0")"
TS7="node node_modules/typescript/bin/tsc"
FLAGS="--noEmit --strict --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck"
NAMES=("select+where" "join" "insert" "update" "jsonArrayFrom relation" "model-style wrapper")

# Baseline: schema only, no queries
node gen-types.mjs 1000 30 0 cases/kind-none >/dev/null
printf "%-24s %8s\n" "schema only (0 queries)" "$( { /usr/bin/time -f %e $TS7 $FLAGS cases/kind-none/db.ts cases/kind-none/queries.ts >/dev/null; } 2>&1 )s"

for k in 0 1 2 3 4 5; do
  dir="cases/kind-$k"
  node gen-types.mjs 1000 30 300 "$dir" "$k" >/dev/null
  printf "%-24s %8s\n" "${NAMES[$k]} x300" "$( { /usr/bin/time -f %e $TS7 $FLAGS $dir/db.ts $dir/queries.ts >/dev/null; } 2>&1 | tail -1 )s"
done
