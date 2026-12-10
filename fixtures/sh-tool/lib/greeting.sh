#!/bin/sh
# Builds the greeting text for a style and a name.

make_greeting() {
  style=$1
  name=$2
  case "$style" in
    plain) printf 'Hello, %s.\n' "$name" ;;
    loud) printf 'HELLO, %s!\n' "$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')" ;;
    polite) printf 'Good day, %s. It is a pleasure to meet you.\n' "$name" ;;
    *)
      printf 'greet: unknown style: %s\n' "$style" >&2
      return 2
      ;;
  esac
}
