#!/bin/sh
# The proof's command: install the checker if it is missing, then check the spec.
# TLC exits 0 only when the invariant holds in every reachable state.
set -eu
jar="$(sh ./setup.sh)"
meta="$(mktemp -d)"
trap 'rm -rf "$meta"' EXIT
java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -deadlock -workers 1 -metadir "$meta" -config ClaimLimit.cfg ClaimLimit.tla
