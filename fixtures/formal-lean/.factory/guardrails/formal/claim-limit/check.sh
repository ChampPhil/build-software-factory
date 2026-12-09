#!/bin/sh
# The proof's command: install the checker if it is missing, then check the proof.
# Lean exits 0 only when every theorem in the file is proven.
set -eu
ELAN_HOME="$(sh ./setup.sh)"
export ELAN_HOME
"$ELAN_HOME/bin/lean" Claims.lean
