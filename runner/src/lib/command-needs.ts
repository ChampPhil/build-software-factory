/**
 * What each `bsf` command needs from the place it runs, written down once.
 *
 * Why this exists: a command that was missing a part it relies on used to
 * notice, quietly do something smaller, and carry on. The text shortener
 * never ran in CI because the step that stores a report never got the model
 * key; the command saw "no key", showed long text as written, and nothing
 * said so. A person then read a worse result and could not tell the factory
 * had a fault.
 *
 * The rule now: a command whose needs are not met stops at once and says,
 * in plain words, what is missing and why the command wants it. It never
 * runs in a smaller mode. A workflow step that runs a command must give it
 * what this table says it needs; a test reads every workflow and checks that.
 *
 * `where` says where a need is enforced:
 *   - "ci":         only inside GitHub Actions. A developer on their own
 *                   machine may be signed in some other way (for example
 *                   `gh auth login`), so the command is meant to run there.
 *   - "everywhere": always. The command has no mode without it.
 */

export type Where = "ci" | "everywhere";

/** One thing the command cannot do without. Any one of `names` is enough. */
export interface Need {
  readonly names: readonly string[];
  /** Plain words: what the thing is for, finishing "it is needed because". */
  readonly why: string;
  readonly where: Where;
  /** The need does not hold when this flag is given: the command takes another path that does not use it. */
  readonly unlessFlag?: string;
}

/** A path the command reads, named by the flag that carries it. */
export interface FileNeed {
  readonly flag: string;
  readonly kind: "file" | "dir";
  readonly why: string;
}

export interface CommandNeeds {
  readonly needs: readonly Need[];
  readonly files?: readonly FileNeed[];
  /** For a command that needs nothing: why, so an empty entry is a decision and not an omission. */
  readonly nothing?: string;
}

/** GitHub answers the factory's calls only when they carry a token. */
export const GITHUB_TOKEN_NEED: Need = {
  names: ["GH_TOKEN", "GITHUB_TOKEN"],
  why: "it reads and writes the factory's records on GitHub, and GitHub only answers a call that carries a token",
  where: "ci",
};

/** The model call behind the factory's text checks and explanations. */
export const MODEL_KEY_NEED: Need = {
  names: ["ANTHROPIC_API_KEY"],
  why: "it asks a model to judge, shorten or explain text that people will read, and the model only answers a call that carries this key",
  where: "everywhere",
};

/** The key, for a command that has a local mode without it: only inside Actions is it required. */
export const MODEL_KEY_IN_CI_NEED: Need = { ...MODEL_KEY_NEED, where: "ci" };

/** A command that mints its own token from the App's key may be given the key instead of a token. */
export const TOKEN_OR_APP_KEY_NEED: Need = {
  names: ["GH_TOKEN", "GITHUB_TOKEN", "FACTORY_APP_PRIVATE_KEY"],
  why: "it reads and writes the factory's records on GitHub, and GitHub only answers a call that carries a token, or the App's key to make one",
  where: "ci",
};

const GH: readonly Need[] = [GITHUB_TOKEN_NEED];
const GH_AND_KEY: readonly Need[] = [GITHUB_TOKEN_NEED, MODEL_KEY_NEED];

const LOCAL = (why: string): CommandNeeds => ({ needs: [], nothing: why });
const ON_GITHUB: CommandNeeds = { needs: GH };

/**
 * Keyed by the command's first word, or by "first second" when the
 * sub-command needs something different. A sub-command entry wins.
 *
 * Every `case` of the CLI's dispatcher must have an entry here: a test checks
 * it, so a new command cannot be added without saying what it needs.
 */
export const COMMAND_NEEDS: Readonly<Record<string, CommandNeeds>> = {
  // ---- no environment needed: they read the files they are given, or the machine they run on
  version: LOCAL("it prints the version"),
  schemas: LOCAL("it lists the schemas built into the runner"),
  check: LOCAL("the agent runs it inside its sandbox to check the files it wrote; it reads only those files and the checkout"),
  validate: LOCAL("it checks a file it is given against a built-in schema"),
  models: LOCAL("it reads factory.yaml from the checkout"),
  "repo-prose": LOCAL("it reads the checkout"),
  media: LOCAL("it prepares the media tools on the machine it runs on"),
  "scan-asset-hosts": LOCAL("it reads the checkout"),
  "prose-budget": LOCAL("it reads the checkout"),
  "agent-block": LOCAL("it writes a short note into files in the checkout and never calls GitHub"),
  "schema-surface": LOCAL("it reads the runner's own schemas"),
  guardrails: LOCAL("it reads the checkout and the files it is given"),
  "recompile-prepare": LOCAL("it prepares files in the checkout"),
  browser: LOCAL("it starts a browser on the machine it runs on"),
  "local-hook": LOCAL("it runs on a developer's machine, inside their coding agent"),
  "contribute-corrections": LOCAL("it reads the developer's own agent sessions on their machine"),
  "mine-corrections": LOCAL("it reads the developer's own agent sessions on their machine"),
  score: LOCAL("it grades runs from files it is given, on a developer's machine"),
  settings: LOCAL("it reads and writes the checkout's settings"),
  credentials: LOCAL("it reports which credentials the step was given, so it cannot require them"),
  surfaces: LOCAL("it reads the checkout"),
  evidence: LOCAL("it adds to files in the run's own folder"),
  look: LOCAL("it reads one picture and writes a copy of it beside it"),
  sheet: LOCAL("it reads pictures or a recording and writes one sheet beside them"),
  "step-report": ON_GITHUB,
  "dashboard-link": LOCAL("it builds a link from the repository name"),
  dashboard: LOCAL("it opens the dashboard on a developer's machine"),
  doctor: LOCAL("it is the check a developer runs to see what is missing, so it cannot require it"),
  context: LOCAL("it reads the checkout"),
  practice: LOCAL("it reads the checkout"),
  watch: LOCAL("it prints a live run's state on a developer's machine"),
  live: LOCAL("it starts and stops the live reporter on the machine it runs on, and mints its own token"),
  setup: LOCAL("it runs the setup agent's steps; each sub-command that talks to GitHub says so below"),
  sandbox: LOCAL("it works on the checkout and the machine; each sub-command that talks to GitHub says so below"),
  env: LOCAL("it reads the checkout; each sub-command that talks to GitHub says so below"),
  picture: LOCAL("it reads the picture files; each sub-command that talks to GitHub says so below"),
  policy: ON_GITHUB,
  spec: LOCAL("it checks a spec file it is given"),
  "spec check": { needs: [], nothing: "the agent runs it in its sandbox on a draft it wrote", files: [{ flag: "file", kind: "file", why: "it checks the spec draft the agent wrote there" }] },
  assess: LOCAL("it reads the checkout"),
  journeys: LOCAL("it reads the checkout"),

  // ---- the factory's records, on GitHub
  intake: { needs: [GITHUB_TOKEN_NEED, MODEL_KEY_IN_CI_NEED] },
  run: ON_GITHUB,
  rollup: ON_GITHUB,
  budget: ON_GITHUB,
  "merge-queue": ON_GITHUB,
  quota: ON_GITHUB,
  garden: ON_GITHUB,
  conflicts: ON_GITHUB,
  review: ON_GITHUB,
  "sync-settings": ON_GITHUB,
  upgrade: ON_GITHUB,
  enforcement: ON_GITHUB,
  attribution: ON_GITHUB,
  audit: ON_GITHUB,
  comment: ON_GITHUB,
  retry: ON_GITHUB,
  dispatch: ON_GITHUB,
  request: ON_GITHUB,
  brainstorm: ON_GITHUB,
  talk: { needs: [TOKEN_OR_APP_KEY_NEED, MODEL_KEY_NEED] },
  uninstall: ON_GITHUB,
  "fetch-work-item": ON_GITHUB,
  "write-spec": ON_GITHUB,
  "write-triage": ON_GITHUB,
  // The acceptance judge asks the model about the captures, and reads and stores records on GitHub.
  acceptance: { needs: GH_AND_KEY },
  "fetch-gate-failures": ON_GITHUB,
  "fetch-artifact": ON_GITHUB,
  "store-media": ON_GITHUB,
  "harden-context": ON_GITHUB,
  "review-collect": ON_GITHUB,
  "review-write": ON_GITHUB,
  gates: ON_GITHUB,

  // ---- sub-commands that differ from their command
  "budget measure": LOCAL("it adds up the step's cost from files on the runner"),
  "garden check": LOCAL("it runs the repo's own tools on the runner and holds no token"),
  // It mints its own token from the App's key, so it needs the App, not a token.
  "live start": {
    needs: [
      { names: ["FACTORY_APP_PRIVATE_KEY"], why: "it makes its own GitHub token from the App's key, to show a person what the run is doing", where: "ci" },
      { names: ["FACTORY_APP_CLIENT_ID"], why: "it names the GitHub App that makes that token", where: "ci" },
    ],
  },
  "live stop": LOCAL("it stops the live reporter on the machine it runs on"),
  "env scan": ON_GITHUB,
  "env apply": ON_GITHUB,
  "picture show": LOCAL("the agent runs it in its sandbox, where there is no token"),
  "picture snapshot": ON_GITHUB,
  "picture write": ON_GITHUB,
  "picture due": ON_GITHUB,
  "picture collect": ON_GITHUB,
  "guardrail-finder": LOCAL("the agent and the runner both use it; each sub-command that talks to GitHub says so below"),
  "guardrail-finder collect": LOCAL("it reads the checkout and the guardrail list"),
  "guardrail-finder file": ON_GITHUB,
  // `--trial FILE` only prints where a trial's time went; without it the report goes to GitHub.
  // Planning reads GitHub (the newest release, the open pull request), and the pull request step writes to it.
  // Applying only reads a release folder and writes this checkout, so it is given no token at all.
  "upgrade merge": LOCAL("it reads a release folder and writes this checkout's settings; it never calls GitHub"),
  "upgrade apply": LOCAL("it reads a release folder and writes this checkout; it never calls GitHub, so it is given no token"),
  "sandbox report": { needs: [{ ...GITHUB_TOKEN_NEED, unlessFlag: "trial" }] },
  "sandbox trial": LOCAL("it runs the candidate sandbox on the machine it is on"),
  "sandbox secrets": ON_GITHUB,
  "setup boot": LOCAL("the setup agent and the boot workflow both run it; it reads the checkout"),
  "setup submit": LOCAL("the setup agent runs it in its sandbox on files it wrote"),
  "setup plan": ON_GITHUB,
  "setup finish": ON_GITHUB,
  "setup start": ON_GITHUB,
  "setup ready": ON_GITHUB,
  "setup pr": ON_GITHUB,
  "gates static": LOCAL("it runs the repository's own checks on the checkout"),
  "gates coverage": LOCAL("it runs the repository's own checks on the checkout"),
  "gates tests": LOCAL("it runs the repository's own tests on the checkout"),
  "gates record": ON_GITHUB,
  "run fail-step": { needs: GH_AND_KEY },
  // Every report command reads the stored reports on GitHub. Storing one runs in an agent job's
  // post-steps, where GitHub's workflow compiler allows no secret, so it asks no model: the length
  // limits are kept while the agent works, and anything still over a limit is recorded as a fault.
  report: ON_GITHUB,
  "report store": { needs: GH },
  // The agent runs these inside its own sandbox, where there is no token.
  "report guide": LOCAL("the agent runs it in its sandbox to read the report rules"),
  "report breakdown-check": LOCAL("the agent runs it in its sandbox on files it wrote"),
  "report brief-check": LOCAL("the agent runs it in its sandbox on files it wrote"),
  "report setup": { needs: GH_AND_KEY },
};

/** The entry that governs `bsf first [second]`, or null when the command has none. */
export function needsOf(command: readonly string[]): { readonly key: string; readonly entry: CommandNeeds } | null {
  const [first, second] = command;
  if (first === undefined) return null;
  if (second !== undefined) {
    const both = COMMAND_NEEDS[`${first} ${second}`];
    if (both !== undefined) return { key: `${first} ${second}`, entry: both };
  }
  const one = COMMAND_NEEDS[first];
  return one === undefined ? null : { key: first, entry: one };
}

/** The needs of a command that are in force where it runs now. */
function inForce(
  needs: readonly Need[],
  env: Readonly<Record<string, string | undefined>>,
  args: Readonly<Record<string, string | boolean>>,
): readonly Need[] {
  const inCi = env["GITHUB_ACTIONS"] === "true";
  return needs.filter((n) => (n.where === "everywhere" || inCi) && (n.unlessFlag === undefined || args[n.unlessFlag] === undefined));
}

/** Does the environment give this need at least one of its names, with a value? */
export function isMet(need: Need, env: Readonly<Record<string, string | undefined>>): boolean {
  return need.names.some((n) => (env[n] ?? "") !== "");
}


/**
 * What is missing for `command` in `env`, as sentences a person can act on.
 * Empty when the command can run.
 *
 * @param command - the words before the first flag, e.g. ["report", "store"]
 * @param args - the parsed flags, for the files a command reads
 * @param env - the environment the command will run in
 * @param exists - how to tell whether a path is there, and which kind
 */
export function unmetNeeds(
  command: readonly string[],
  args: Readonly<Record<string, string | boolean>>,
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => "file" | "dir" | null,
): readonly string[] {
  const found = needsOf(command);
  if (found === null) return [];
  const label = `bsf ${found.key}`;
  const out: string[] = [];
  for (const need of inForce(found.entry.needs, env, args)) {
    if (isMet(need, env)) continue;
    const names = need.names.join(" or ");
    out.push(
      `${label} cannot run: ${names} is not set. It is needed because ${need.why}. ` +
        `This step must be given it (in a workflow step, under env:, for example ${need.names[0]}: \${{ secrets.${need.names[0]} }}).`,
    );
  }
  for (const f of found.entry.files ?? []) {
    const value = args[f.flag];
    // A flag that is not given is the command's own usage error to report.
    if (typeof value !== "string") continue;
    const kind = exists(value);
    if (kind === null) out.push(`${label} cannot run: ${value} is not there. It is needed because ${f.why}. Nothing wrote it there, or it was written somewhere else.`);
    else if (kind !== f.kind) out.push(`${label} cannot run: ${value} is a ${kind}, not a ${f.kind}. It is needed because ${f.why}.`);
  }
  return out;
}

/**
 * What a workflow step must provide for a command: the names it must set in
 * its env. Used by the test that reads every workflow. Only needs that hold
 * in CI count, which is everything the step can be asked for.
 */
export function stepNeedsFor(command: readonly string[]): readonly Need[] {
  const found = needsOf(command);
  return found === null ? [] : found.entry.needs;
}
