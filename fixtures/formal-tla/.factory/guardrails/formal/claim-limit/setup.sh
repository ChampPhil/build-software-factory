#!/bin/sh
# Installs the TLA+ checker into the shared formal cache, once. Prints the path
# of the checker on its last line. Everything else goes to stderr.
set -eu
cache="${FACTORY_FORMAL_CACHE:-$HOME/.cache/factory-formal}"
jar="$cache/tla2tools-1.8.0.jar"
if [ ! -f "$jar" ]; then
  mkdir -p "$cache"
  part="$jar.part.$$"
  curl -fsSL --retry 3 -o "$part" "https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar" >&2
  echo "28db9aefb82351b746c3d87cfab58a9c82ae704ebcc9ee7544b79e68462d6f1b  $part" | sha256sum -c - >&2
  mv "$part" "$jar"
fi
echo "$jar"
