import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { scriptHazards, describeHazard } from "../lib/script_hazards.js";
import { outcome, notApplicable, allFindings, type CheckOutcome } from "../lib/applicability.js";
import { ecosystemScripts, ecosystemLocks, RECOGNISED, type EcoCtx } from "./consistency_ecosystems.js";

/**
 * Cross-artifact consistency — the twelfth analysis kind (doc 01).
 *
 * Every other kind reads one artifact: a file's text, its syntax tree, its
 * types, the import graph. This one compares two artifacts that are supposed
 * to agree and do not — and that is a class of bug no linter catches, because
 * each file is individually fine.
 *
 * The checks here were chosen because each one has bitten a real repository
 * and each is decidable without running anything:
 *
 * - a variable the code reads from the environment that the example file does
 *   not mention, so a new checkout starts and fails at runtime;
 * - a command the README tells people to run that the manifest does not
 *   define, so the documented first step does not work;
 * - a dependency the manifest declares that the lockfile does not carry, so
 *   an install reproduces something other than what was reviewed;
 * - a command the runbook records for the factory to run whose chain touches
 *   persistent state, which the runbook does not say.
 *
 * Each finding names both artifacts, because a mismatch is never a fault in
 * one of them alone and the fix depends on which one is right.
 */

export interface ConsistencyFinding {
  readonly check:
    | "env_undocumented"
    | "env_unused"
    | "env_no_example"
    | "documented_script_missing"
    | "dependency_unlocked"
    | "runbook_command_touches_state";
  /** The two files that disagree. */
  readonly between: readonly [string, string];
  readonly detail: string;
}

export interface ConsistencyInput {
  readonly root: string;
  /** Source files to scan, repo-relative. */
  readonly files: readonly string[];
  readonly read?: (path: string) => string;
}

/** Variables read from the environment, with where each was read. */
export function envVarsUsed(source: string): readonly string[] {
  const found = new Set<string>();
  // Written with lowercase placeholders on purpose. This function matches
  // uppercase names anywhere in a file, comments included, so a comment
  // spelling out an example in uppercase makes the scanner report its own
  // documentation as a variable the project needs — which is exactly what
  // happened when it was first run against this repository.
  const patterns = [
    // process.env.<name> and process.env["<name>"]
    /process\.env\.([A-Z][A-Z0-9_]{2,})/g,
    /process\.env\[\s*["'`]([A-Z][A-Z0-9_]{2,})["'`]\s*\]/g,
    // os.environ["<name>"], os.getenv("<name>"), os.environ.get("<name>")
    /os\.environ(?:\.get)?\[?\s*\(?\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    /os\.getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    // os.Getenv("<name>") in Go
    /os\.Getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
    // The ${{ secrets.<name> }} and ${{ vars.<name> }} forms in workflows
    /\$\{\{\s*(?:secrets|vars)\.([A-Z][A-Z0-9_]{2,})\s*\}\}/g,
    // Java and Kotlin: System.getenv("<name>")
    /System\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
    // C#: Environment.GetEnvironmentVariable("<name>")
    /Environment\.GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
    // Rust: env::var("<name>"), std::env::var_os("<name>")
    /env::var(?:_os)?\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
    // Ruby: ENV["<name>"], ENV.fetch("<name>")
    /ENV(?:\.fetch\(|\[)\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    // PHP: getenv('<name>'), $_ENV['<name>'], $_SERVER['<name>']
    /getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    /\$_(?:ENV|SERVER)\[\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    // Elixir: System.get_env("<name>"), System.fetch_env!("<name>")
    /System\.(?:get_env|fetch_env!?)\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      const name = m[1];
      if (name !== undefined) found.add(name);
    }
  }
  return [...found].sort();
}

/** Names declared in a dotenv-style file, values ignored. */
export function envVarsDeclared(text: string): readonly string[] {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
    if (m?.[1] !== undefined) names.add(m[1]);
  }
  return [...names].sort();
}

/** Commands a README tells people to run, from its fenced shell blocks. */
export function documentedScripts(markdown: string, runner: "npm" | "yarn" | "pnpm" = "npm"): readonly string[] {
  const scripts = new Set<string>();
  // Only inside fenced blocks: prose mentioning `npm run build` in a sentence
  // is not an instruction to run it, and treating it as one produced noise.
  for (const block of markdown.matchAll(/```[a-z]*\n([\s\S]*?)```/g)) {
    const body = block[1] ?? "";
    for (const m of body.matchAll(new RegExp(`\\b${runner}\\s+run\\s+([a-z0-9:_-]+)`, "g"))) {
      const name = m[1];
      if (name !== undefined) scripts.add(name);
    }
  }
  return [...scripts].sort();
}

const IGNORED_ENV = new Set([
  // Set by the platform, never written down by a project.
  "NODE_ENV", "CI", "HOME", "PATH", "PWD", "USER", "SHELL", "TZ", "LANG", "TERM",
  "PORT", "HOSTNAME", "DEBUG", "NODE_OPTIONS", "GITHUB_TOKEN", "GITHUB_OUTPUT",
  "GITHUB_ENV", "GITHUB_REPOSITORY", "GITHUB_SHA", "GITHUB_REF", "GITHUB_ACTOR",
  "GITHUB_EVENT_NAME", "GITHUB_WORKSPACE", "RUNNER_OS", "RUNNER_TEMP",
  "GITHUB_EVENT_PATH", "GITHUB_HEAD_SHA", "GITHUB_BASE_REF", "GITHUB_RUN_ID",
  "GITHUB_API_URL", "GITHUB_SERVER_URL", "GITHUB_JOB", "GITHUB_REF_NAME",
  "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "SSH_AUTH_SOCK",
]);

/**
 * A path whose environment-variable mentions are test data rather than
 * configuration.
 *
 * Run against a repo with a real test suite, the env check reported sixty-odd
 * variables — most of them names invented inside test fixtures. A name that
 * appears only in a test is not a variable the application needs, and a check
 * that reports it teaches people to ignore the check.
 */
export function isTestPath(path: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|spec|fixtures|e2e|testdata)(\/|$)/.test(path) ||
    /\.(test|spec)\.[a-z]+$/.test(path) ||
    /(^|\/)conftest\.py$/.test(path)
  );
}

/** Extensions of the languages `envVarsUsed` reads. */
export const ENV_LANGUAGES = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|kt|kts|cs|rs|rb|php|ex|exs|ya?ml)$/;

/** Just the findings, for callers that only act on problems. */
export function checkConsistency(input: ConsistencyInput): readonly ConsistencyFinding[] {
  return allFindings(checkConsistencyOutcomes(input));
}

/**
 * Every check, each saying whether it found something, found nothing, or
 * could not apply here — and why. An empty list used to mean all three.
 */
export function checkConsistencyOutcomes(input: ConsistencyInput): readonly CheckOutcome<ConsistencyFinding>[] {
  const exists = (p: string): boolean =>
    input.read === undefined ? existsSync(join(input.root, p)) : safe(() => input.read?.(p)) !== null;
  const findings = findConsistency(input);
  const of = (check: ConsistencyFinding["check"]): readonly ConsistencyFinding[] => findings.filter((f) => f.check === check);

  const sources = input.files.filter((f) => ENV_LANGUAGES.test(f) && !isTestPath(f));
  const example = [".env.example", ".env.sample", ".env.template"].find(exists);
  const readme = ["README.md", "readme.md", "Readme.md"].find(exists);
  const hasPkg = exists("package.json");
  const out: CheckOutcome<ConsistencyFinding>[] = [];

  if (sources.length === 0) {
    const why = "no source in a language this check reads (JS/TS, Python, Go, Java, Kotlin, C#, Rust, Ruby, PHP, Elixir)";
    out.push(notApplicable("env_no_example", why), notApplicable("env_undocumented", why), notApplicable("env_unused", why));
  } else {
    out.push(outcome("env_no_example", of("env_no_example")));
    if (example === undefined) {
      const why = "there is no .env.example to compare the code against";
      out.push(notApplicable("env_undocumented", why), notApplicable("env_unused", why));
    } else {
      out.push(outcome("env_undocumented", of("env_undocumented")), outcome("env_unused", of("env_unused")));
    }
  }

  const eco = ecoCtx(input, exists);
  const scriptSources = ecosystemScripts(eco);
  const locks = ecosystemLocks(eco);
  const noEcosystem = `no recognised ecosystem: looked for ${RECOGNISED}`;
  const whyNot = (list: readonly { why?: string }[]): string => list.map((s) => s.why).filter((w) => w !== undefined).join("; ");

  const judgeable = scriptSources.filter((s) => s.judgeMissing);
  if (!hasPkg && judgeable.length === 0) {
    out.push(notApplicable("documented_script_missing", scriptSources.length === 0 ? noEcosystem : whyNot(scriptSources)));
  } else if (readme === undefined) out.push(notApplicable("documented_script_missing", "there is no README to read commands from"));
  else out.push(outcome("documented_script_missing", of("documented_script_missing")));

  const lockable = locks.filter((l) => l.lockfile !== null);
  const npmLocked = hasPkg && exists("package-lock.json");
  if (!npmLocked && lockable.length === 0) {
    if (hasPkg) out.push(notApplicable("dependency_unlocked", "it reads package-lock.json, yarn.lock, pnpm-lock.yaml or bun.lock; this repo has none of them"));
    else if (locks.length === 0) out.push(notApplicable("dependency_unlocked", noEcosystem));
    else out.push(notApplicable("dependency_unlocked", `${locks.map((l) => l.manifest).join(", ")} found, with no lockfile to compare it against`));
  } else out.push(outcome("dependency_unlocked", of("dependency_unlocked")));

  const runbook = ["context/runbook.md", "context/RUNBOOK.md"].find(exists);
  const hazardSources = scriptSources.filter((s) => s.scripts !== null);
  if (runbook === undefined) out.push(notApplicable("runbook_command_touches_state", "there is no factory runbook here to check"));
  else if (!hasPkg && hazardSources.length === 0) {
    out.push(notApplicable("runbook_command_touches_state", scriptSources.length === 0 ? noEcosystem : whyNot(scriptSources)));
  } else out.push(outcome("runbook_command_touches_state", of("runbook_command_touches_state")));

  return out;
}

function findConsistency(input: ConsistencyInput): readonly ConsistencyFinding[] {
  const read = input.read ?? ((p: string) => readFileSync(join(input.root, p), "utf8"));
  const exists = (p: string): boolean =>
    input.read === undefined ? existsSync(join(input.root, p)) : safe(() => input.read?.(p)) !== null;

  const findings: ConsistencyFinding[] = [];

  /* ------------------------------------ environment variables vs the example */

  const exampleFile = [".env.example", ".env.sample", ".env.template"].find(exists);

  const usedIn = new Map<string, string>();
  for (const file of input.files) {
    if (isTestPath(file)) continue;
    const text = safe(() => read(file));
    if (text === null) continue;
    for (const name of envVarsUsed(text)) {
      if (!usedIn.has(name) && !IGNORED_ENV.has(name)) usedIn.set(name, file);
    }
  }

  if (exampleFile === undefined) {
    // The commonest form of this inconsistency by far: a repo whose code
    // needs a dozen variables and whose checkout documents none of them.
    // Reported once rather than per variable — it is one missing file.
    const MIN_TO_REPORT = 3;
    if (usedIn.size >= MIN_TO_REPORT) {
      const names = [...usedIn.keys()].sort();
      findings.push({
        check: "env_no_example",
        // Repo-level, so naming one arbitrary source file would mislead.
        between: ["the source files scanned", ".env.example"],
        detail:
          `${usedIn.size} environment variable(s) are read and there is no .env.example to name them: ` +
          `${names.slice(0, 8).join(", ")}${names.length > 8 ? `, and ${names.length - 8} more` : ""}. ` +
          `A fresh checkout has no way to know what it needs.`,
      });
    }
  }

  if (exampleFile !== undefined) {
    const declared = new Set(envVarsDeclared(read(exampleFile)));

    for (const [name, where] of usedIn) {
      if (declared.has(name)) continue;
      findings.push({
        check: "env_undocumented",
        between: [where, exampleFile],
        detail:
          `${where} reads ${name} from the environment, and ${exampleFile} does not mention it, ` +
          `so a fresh checkout starts without it`,
      });
    }

    for (const name of declared) {
      if (usedIn.has(name) || IGNORED_ENV.has(name)) continue;
      findings.push({
        check: "env_unused",
        between: [exampleFile, "the source files scanned"],
        detail:
          `${exampleFile} asks for ${name}, which nothing scanned reads — either it is dead, ` +
          `or it is read somewhere this scan did not look`,
      });
    }
  }

  /* --------------------------------------- documented commands vs the manifest */

  const readme = ["README.md", "readme.md", "Readme.md"].find(exists);
  const manifest = exists("package.json") ? "package.json" : null;
  if (readme !== undefined && manifest !== null) {
    const pkg = safeJson(() => read(manifest)) as { scripts?: Record<string, unknown> } | null;
    // A manifest that does not parse tells us nothing about what it defines.
    // Treating it as empty would report every documented command as missing,
    // which is a confident claim built on a file we could not read.
    const scripts = pkg === null ? null : new Set(Object.keys(pkg.scripts ?? {}));
    for (const name of scripts === null ? [] : documentedScripts(read(readme))) {
      if (scripts?.has(name) === true) continue;
      findings.push({
        check: "documented_script_missing",
        between: [readme, manifest],
        detail: `${readme} says to run \`npm run ${name}\`, which ${manifest} does not define`,
      });
    }
  }

  /* --------------------------------------------- manifest vs the lockfile */

  if (manifest !== null && exists("package-lock.json")) {
    const pkg = safeJson(() => read(manifest)) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    } | null;
    const lock = safeJson(() => read("package-lock.json")) as {
      packages?: Record<string, unknown>;
    } | null;

    if (pkg !== null && lock?.packages !== undefined) {
      const locked = new Set(
        Object.keys(lock.packages)
          .filter((k) => k.startsWith("node_modules/"))
          .map((k) => k.slice("node_modules/".length)),
      );
      const declared = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const name of Object.keys(declared)) {
        if (locked.has(name)) continue;
        findings.push({
          check: "dependency_unlocked",
          between: [manifest, "package-lock.json"],
          detail:
            `${manifest} declares ${name}, which package-lock.json does not carry, so an install ` +
            `resolves it fresh rather than reproducing what was reviewed`,
        });
      }
    }
  }

  /* ------------------------ runbook commands vs what those commands do */

  /*
   * Phase 2 promises the runbook records which commands touch persistent
   * state. This checks the promise against the manifest.
   *
   * Gated on the runbook existing and naming the script, for two reasons. A
   * repo with no factory has no runbook and no claim to contradict, so there
   * is nothing to report. And a hazard in a script the runbook never runs is
   * the repo's own business — `npm run deploy` deploying is not a finding.
   */
  const runbook = ["context/runbook.md", "context/RUNBOOK.md"].find(exists);
  if (runbook !== undefined && manifest !== null) {
    const pkg = safeJson(() => read(manifest)) as { scripts?: Record<string, string> } | null;
    const text = safe(() => read(runbook));
    if (pkg?.scripts !== undefined && text !== null) {
      for (const h of scriptHazards(pkg.scripts)) {
        // Does the runbook actually tell the factory to run this script?
        const invoked = new RegExp(`\\b(?:npm|pnpm|yarn|bun)\\s+run\\s+${escapeRe(h.script)}\\b`).test(text);
        if (!invoked) continue;
        // Already classified? A runbook that names the effect has kept the
        // promise, and repeating it back would train people to ignore this.
        const classified = new RegExp(
          `${escapeRe(h.command.split(/\s+/)[0] ?? h.command)}[\\s\\S]{0,400}?` +
            `(touches|mutates|persistent state|do not run|destructive|migrat)`,
          "i",
        ).test(text);
        if (classified) continue;
        findings.push({
          check: "runbook_command_touches_state",
          between: [runbook, manifest],
          detail:
            `${runbook} tells the factory to run \`npm run ${h.script}\`, and ${manifest} shows that ` +
            `${describeHazard(h)}. The factory runs this on every verification, unattended, including ` +
            `on pull requests that generated the change being applied. Either give the factory a ` +
            `command without the side effect, or point it at a throwaway target and say so here.`,
        });
      }
    }
  }

  /* -------------------------------------- other ecosystems, same three checks */

  const eco = ecoCtx(input, exists);
  const sources = ecosystemScripts(eco);

  if (readme !== undefined) {
    const readmeText = safe(() => read(readme));
    for (const src of sources) {
      if (!src.judgeMissing || src.scripts === null || readmeText === null) continue;
      for (const name of src.documented(readmeText)) {
        if (name in src.scripts || src.exempt(name)) continue;
        findings.push({
          check: "documented_script_missing",
          between: [readme, src.manifest],
          detail: `${readme} says to run \`${src.display(name)}\`, which ${src.manifest} does not define`,
        });
      }
    }
  }

  for (const lock of ecosystemLocks(eco)) {
    if (lock.lockfile === null) continue;
    for (const name of lock.unlocked) {
      findings.push({
        check: "dependency_unlocked",
        between: [lock.manifest, lock.lockfile],
        detail:
          `${lock.manifest} declares ${name}, which ${lock.lockfile} does not carry, so an install ` +
          `resolves it fresh rather than reproducing what was reviewed`,
      });
    }
  }

  const runbookText = runbook === undefined ? null : safe(() => read(runbook));
  if (runbook !== undefined && runbookText !== null) {
    for (const src of sources) {
      if (src.scripts === null) continue;
      for (const h of scriptHazards(src.scripts)) {
        if (!src.invokes(h.script).test(runbookText)) continue;
        const classified = new RegExp(
          `${escapeRe(h.command.split(/\s+/)[0] ?? h.command)}[\\s\\S]{0,400}?` +
            `(touches|mutates|persistent state|do not run|destructive|migrat)`,
          "i",
        ).test(runbookText);
        if (classified) continue;
        findings.push({
          check: "runbook_command_touches_state",
          between: [runbook, src.manifest],
          detail:
            `${runbook} tells the factory to run \`${src.display(h.script)}\`, and ${src.manifest} shows that ` +
            `${describeHazard(h)}. The factory runs this on every verification, unattended, including ` +
            `on pull requests that generated the change being applied. Either give the factory a ` +
            `command without the side effect, or point it at a throwaway target and say so here.`,
        });
      }
    }
  }

  return findings;
}

function ecoCtx(input: ConsistencyInput, exists: (p: string) => boolean): EcoCtx {
  const read = input.read ?? ((p: string) => readFileSync(join(input.root, p), "utf8"));
  return { read: (p) => safe(() => read(p)), exists, files: input.files };
}

/** Escape a string for use inside a RegExp. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safe<T>(fn: () => T): T | null {
  try {
    const v = fn();
    return v === undefined ? null : v;
  } catch {
    return null;
  }
}

function safeJson(fn: () => string): unknown {
  const text = safe(fn);
  if (text === null) return null;
  // JSON.parse is typed `any`; naming the result unknown keeps that from
  // leaking into every caller, each of which casts to the shape it expects.
  return safe<unknown>(() => JSON.parse(text) as unknown);
}
