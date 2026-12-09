#!/usr/bin/env bash
# Test 1 runner: type-check each case with TypeScript 7 (native) and TypeScript 5.9.
set -euo pipefail
cd "$(dirname "$0")"

TS7="node node_modules/typescript/bin/tsc"
TS59="node node_modules/ts59/bin/tsc"
FLAGS="--noEmit --strict --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck"

#        name        tables cols queries
CASES=(
  "small        20    15   120"
  "medium      100    20   300"
  "large       300    25   600"
  "xlarge     1000    30  1200"
)

printf "%-8s %7s %5s %8s | %10s %8s | %10s %8s\n" case tables cols queries "ts7 time" "ts7 mem" "ts5.9 time" "ts5.9 mem"
for c in "${CASES[@]}"; do
  read -r name t col q <<<"$c"
  dir="cases/$name"
  node gen-types.mjs "$t" "$col" "$q" "$dir" >/dev/null
  files="$dir/db.ts $dir/queries.ts $dir/negative.ts"

  measure() { # prints "seconds maxKB"
    /usr/bin/time -f "%e %M" $1 $FLAGS $files 2>&1 >/tmp/claude-1000/s/878681357395/scratchpad/tsc-$name.log | tail -1 || true
  }
  r7=$(measure "$TS7"); r5=$(measure "$TS59")
  printf "%-8s %7s %5s %8s | %9ss %6sMB | %9ss %6sMB\n" "$name" "$t" "$col" "$q" \
    "$(cut -d' ' -f1 <<<"$r7")" "$(( $(cut -d' ' -f2 <<<"$r7") / 1024 ))" \
    "$(cut -d' ' -f1 <<<"$r5")" "$(( $(cut -d' ' -f2 <<<"$r5") / 1024 ))"
done

echo
echo "Errors (should be empty for every case; typos are expected and silenced by @ts-expect-error):"
for c in "${CASES[@]}"; do
  read -r name _ <<<"$c"
  $TS7 $FLAGS cases/$name/db.ts cases/$name/queries.ts cases/$name/negative.ts >/dev/null 2>&1 && echo "  $name ts7: OK" || { echo "  $name ts7: ERRORS"; $TS7 $FLAGS cases/$name/*.ts | head -5; }
  $TS59 $FLAGS cases/$name/db.ts cases/$name/queries.ts cases/$name/negative.ts >/dev/null 2>&1 && echo "  $name ts5.9: OK" || { echo "  $name ts5.9: ERRORS"; $TS59 $FLAGS cases/$name/*.ts | head -5; }
done
