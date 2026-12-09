#!/bin/sh
# Installs elan and one pinned Lean toolchain into the shared formal cache, once.
# Prints the elan folder on its last line. Everything else goes to stderr.
set -eu
cache="${FACTORY_FORMAL_CACHE:-$HOME/.cache/factory-formal}"
ELAN_HOME="$cache/elan"
export ELAN_HOME
version="v4.15.0"
if [ ! -x "$ELAN_HOME/bin/elan" ]; then
  mkdir -p "$cache"
  work="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$work/elan.tar.gz" "https://github.com/leanprover/elan/releases/download/v3.1.1/elan-x86_64-unknown-linux-gnu.tar.gz" >&2
  echo "4f084c99b3cd2cda057f690792541f679aa3f43f695941dc3a6874895f78e87e  $work/elan.tar.gz" | sha256sum -c - >&2
  tar -xzf "$work/elan.tar.gz" -C "$work"
  "$work/elan-init" -y --no-modify-path --default-toolchain none >&2
  rm -rf "$work"
fi
if ! "$ELAN_HOME/bin/elan" toolchain list | grep -q "$version"; then
  "$ELAN_HOME/bin/elan" toolchain install "leanprover/lean4:$version" >&2
fi
"$ELAN_HOME/bin/elan" default "leanprover/lean4:$version" >&2
echo "$ELAN_HOME"
