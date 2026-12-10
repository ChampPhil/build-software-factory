#!/bin/sh
# The tool's tests. Plain sh, no dependencies: sh test/run.sh
set -u

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
greet="sh $root/bin/greet"
failed=0

check() {
  label=$1
  want=$2
  got=$3
  if [ "$got" = "$want" ]; then
    printf 'ok   %s\n' "$label"
  else
    printf 'FAIL %s\n  want: %s\n  got:  %s\n' "$label" "$want" "$got"
    failed=$((failed + 1))
  fi
}

check "plain greeting" "Hello, world." "$($greet world)"
check "loud greeting" "HELLO, WORLD!" "$($greet --style loud world)"
check "polite greeting" "Good day, Ada. It is a pleasure to meet you." "$($greet --style polite Ada)"

$greet --help >/dev/null 2>&1
check "help exits 0" "0" "$?"

$greet >/dev/null 2>&1
check "no name exits 2" "2" "$?"

$greet --style shouty world >/dev/null 2>&1
check "unknown style exits 2" "2" "$?"

if [ "$failed" -ne 0 ]; then
  printf '%s test(s) failed\n' "$failed"
  exit 1
fi
printf 'all tests passed\n'
