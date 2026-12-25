#!/usr/bin/env bash
set -euo pipefail

# Run the workflow's path filter without GitHub credentials or network access.
workflow=.github/workflows/ci.yml
filter=$(sed -n '/^          socket=false$/,/^          echo "rest_bench=\$rest_bench"/p' "$workflow")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

check_paths() (
  cd "$work"
  expected=$1
  shift
  printf '%s\n' "$@" > changed.txt
  : > outputs
  GITHUB_OUTPUT=outputs bash -eu -c "$filter"
  actual=$(<outputs)
  if [[ "$actual" != "$expected" ]]; then
    printf 'Unexpected CI selection for %s\nExpected:\n%s\nActual:\n%s\n' "$*" "$expected" "$actual" >&2
    exit 1
  fi
)

all=$'socket=true\nbench=true\nrest_bench=true'
for file in Dockerfile .nvmrc .github/workflows/ci.yml package.json package-lock.json; do
  check_paths "$all" "$file"
done
check_paths $'socket=false\nbench=false\nrest_bench=false' README.md
check_paths $'socket=false\nbench=false\nrest_bench=true' src/presentation/http/example.ts README.md
check_paths $'socket=true\nbench=false\nrest_bench=false' tests/config/vitest.sql-recovery.config.mjs
check_paths $'socket=false\nbench=true\nrest_bench=false' tests/config/vitest.perf.config.mjs
check_paths $'socket=false\nbench=false\nrest_bench=true' tests/config/vitest.rest-perf.config.mjs

for event in pull_request push; do
  paths=$(sed -n "/^  $event:$/,/^  [^ ]/p" .github/workflows/native-agent-tests.yml)
  for file in Dockerfile .nvmrc tests/config/vitest.{desktop-bootstrap,sql-recovery}.config.mjs; do
    if ! grep -Fxq "      - $file" <<< "$paths"; then
      echo "Native agent workflow misses $file on $event" >&2
      exit 1
    fi
  done
done
