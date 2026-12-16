# The Sandbox

A sandbox is an isolated place where the app runs the same way every time. Agents build, test, and verify inside it. A compromised agent cannot reach a laptop or a secret from there. Agents hold no write token. The test machine the app runs on can reach the internet, so installs and calls to outside services work; no host list is kept or enforced. The agent's own commands run behind gh-aw's firewall. Their changes leave only as checked safe outputs.

Two properties follow:

- **The same app every time.** Setup reuses the repository's devcontainer, Dockerfile, or setup script, and describes the result as a `devcontainer.json`. When the repository has none, setup generates one from the language, the install, and the services the app needs.
- **Proof it actually started.** The setup job brings that sandbox up on a GitHub runner, runs the commands, starts the app, and screenshots it. Secrets the app needs in order to run are stored as repository secrets and read as environment variables.

The posture is chosen per repository. Agents run in gh-aw's sandbox on the default Docker profile. A repository whose app needs an Actions service container, such as a database, needs `sandbox.agent.runtime: docker-sudo-iptables`, which runs with host privileges. Setup detects that, says so, and prefers starting the dependency inside the agent's network where that works. The posture is a literal written at compile time. Changing it later is a recompile.

How setup builds the sandbox, phase by phase, is [Setup](Setup.md).

## What the agent is given

The app runs on the runner. The agent runs in its own container, which is a different machine for files: it sees only the repo checkout, `/tmp/gh-aw`, and the read-only `gh-aw` folder in the runner's temp folder. The rest of the runner is hidden on purpose, because it holds the factory's tools and the app's secret values.

So the agent's settings file is an allow-list. It holds only the settings the repo's own sandbox manifest declares (never a secret or a test credential), with service addresses pointed to where the container reaches them, plus the factory's own addresses. Anything the runner adds for itself, such as certificate settings for the app's fake third parties, is left out. The app on the runner still gets everything it needs.

The info file follows the same rule. It names no file on the runner. The app's log is read with `bsf sandbox app-log`, which asks the runner for it, and the request log is a copy kept where the agent can read it.

One check backs this up. When `bsf sandbox start` writes anything for the agent, it stops with a plain error if any value names a file outside the folders the container can see. That list lives in one place, `runner/src/lib/agent-visible.ts`, and reads its folders from the environment when it runs.
