# sh-tool

A tiny command-line tool made of shell scripts. It is a fixture for the
software factory: a product that is not a website, with no web address, no
server and no build.

```
bin/greet world                  # Hello, world.
bin/greet --style loud world     # HELLO, WORLD!
bin/greet --help
```

Test it with plain `sh`, no dependencies:

```
sh test/run.sh
```

## ShellCheck

The factory's sandbox record declares ShellCheck as a static check
(`shellcheck -f gcc bin/greet lib/*.sh > shellcheck.txt || true`), and one
guardrail in `.factory/guardrails/guardrails.yaml` is proven by running
`shellcheck {file}` on a bad and a good example.

ShellCheck is required for the live and integration runs only (the
`sandbox-on-fixtures` CI job installs it). The tool itself and `sh test/run.sh`
need nothing.
