#!/usr/bin/env bash
set -euo pipefail

OUT="${OUT:-dist}"
MAX_FILE_MB=100
MAX_SITE_MB=1000

cd "$(dirname "$0")"

[ -f index.html ] || { echo "ERROR: index.html not found" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT"

tar -cf - \
  --exclude='./.git' --exclude='./.github' --exclude='./node_modules' \
  --exclude="./$OUT" --exclude='./build.sh' --exclude='./README.md' \
  --exclude='*.zip' --exclude='.DS_Store' \
  --exclude='./data' \
  . | tar -xf - -C "$OUT"
\
touch "$OUT/.nojekyll"

big=$(find "$OUT" -type f -size +"${MAX_FILE_MB}"M)
if [ -n "$big" ]; then
  echo "ERROR: files over ${MAX_FILE_MB} MB:" >&2; echo "$big" >&2; exit 1
fi
size_mb=$(du -sm "$OUT" | cut -f1)
[ "$size_mb" -le "$MAX_SITE_MB" ] || { echo "ERROR: site is ${size_mb} MB (limit ~${MAX_SITE_MB})" >&2; exit 1; }

echo "Built $OUT/: $(find "$OUT" -type f | wc -l) files, ${size_mb} MB"