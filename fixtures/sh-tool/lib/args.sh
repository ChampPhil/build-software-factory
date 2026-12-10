#!/bin/sh
# Reads the command line into WANT_HELP, STYLE and NAME.

usage() {
  cat <<'USAGE'
usage: greet [--style plain|loud|polite] NAME
       greet --help

Prints a greeting for NAME. The default style is plain.
USAGE
}

parse_args() {
  WANT_HELP=no
  STYLE=plain
  NAME=
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help | -h) WANT_HELP=yes ;;
      --style)
        shift
        STYLE=${1:-}
        ;;
      *) NAME=$1 ;;
    esac
    shift
  done
  export WANT_HELP STYLE NAME
}
