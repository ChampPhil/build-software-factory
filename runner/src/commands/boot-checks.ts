/**
 * Checks the boot enforces before it believes the recipe.
 *
 * Purpose:
 *     Enforces universal, stack- and vendor-agnostic invariants over the
 *     sandbox recipe, repository structure, and available secret key names.
 *     It never starts the app, never prints secret values, and never hardcodes
 *     third-party auth libraries or database product names (protocol checks
 *     live in `sandbox-proof.ts` and semantic browser checks live in Stage 2).
 *
 * Key terms:
 *     - Machine-only value: a credential that only the person's computer can
 *       reach, such as localhost on an unstarted port or a local disk path.
 *     - Thinner test: a command that runs part of the suite, such as one
 *       file or a name filter. The boot runs the script the repo declares.
 *     - Marker: data seeded into a database service that a probe verifies.
 *     - Client name: a build-inlined public setting that must exist at build.
 *     - Anti-defeatism gates: structural checks ensuring recipes wire available
 *       `FACTORY_SANDBOX_ENV` keys, account for `docker-compose` services, and
 *       never excuse omissions with false claims about the factory runtime.
 *
 * Exports:
 *     - staticRecipeProblems: recipe checks needing no secret blob.
 *     - bootProblems: full pre-boot checks including secret-key utilization.
 *     - unusedSandboxKeysProblem: dev keys in FACTORY_SANDBOX_ENV left unused.
 *     - droppedComposeServicesProblem: Compose services dropped structurally.
 *     - defeatistExcuseProblem: provably false factory-runtime excuses.
 *     - stubPolicyProblem: structural integrity checks on declared stubs.
 *     - namesFromBootLog: missing or rejected env names parsed from boot logs.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { SandboxManifest } from "./sandbox.js";
import { isBuiltinSkip, isClientName, scanConfigNames } from "./env-names.js";
import { finishLineJourneys, parseDecisions } from "./env-state.js";
import { waysOf } from "../lib/ways.js";
import { pastedSecrets } from "../lib/placeholders.js";

/**
 * The test scripts the repository already declares.
 *
 * root: the repository checkout. A nested package.json counts, and so does
 * a Python, Go, or Rust manifest beside it. A repo with a frontend test
 * script and pytest declares both.
 * Returns one command per declared suite. An empty list means the repo
 * declares no tests.
 */
/**
 * Whether a Python repository actually configures or uses pytest.
 *
 * Returns true when `pytest.ini` or `conftest.py` exists, or when
 * `pyproject.toml` / `setup.cfg` references `pytest` (avoiding false positives
 * on repos that only use `pyproject.toml` for ruff, poetry, or `unittest`).
 *
 * @param root - Repository checkout root.
 * @returns True when pytest is configured in the repository.
 */
function repoUsesPytest(root: string): boolean {
  if (existsSync(join(root, "pytest.ini")) || existsSync(join(root, "conftest.py"))) return true;
  for (const name of ["pyproject.toml", "setup.cfg"]) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, "utf8");
      if (/\bpytest\b/i.test(content)) return true;
    } catch { /* unreadable */ }
  }
  return false;
}

export function repoTestCommands(root: string): readonly string[] {
  const commands: string[] = [];
  const pkg = readTestScript(join(root, "package.json"));
  if (pkg !== null) commands.push(pkg);
  const nested = findNestedPackageTest(root, 0);
  if (nested !== null && !commands.includes(nested)) commands.push(nested);
  if (existsSync(join(root, "go.mod"))) commands.push("go test ./...");
  if (existsSync(join(root, "Cargo.toml"))) commands.push("cargo test");
  if (repoUsesPytest(root)) commands.push("pytest");
  const composer = readTestScript(join(root, "composer.json"));
  if (composer !== null && !commands.includes(composer)) commands.push(composer);
  return commands;
}

/**
 * The test script in one package file.
 *
 * path: package.json or composer.json.
 * Returns the script, or null when there is none.
 */
function readTestScript(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    const doc = JSON.parse(readFileSync(path, "utf8")) as { scripts?: { test?: unknown } };
    if (typeof doc.scripts?.test === "string" && doc.scripts.test.trim() !== "") return doc.scripts.test.trim();
  } catch { /* not JSON */ }
  return null;
}

/**
 * A package.json below the root, for a repo whose app is in a subfolder.
 *
 * dir: where to look.
 * depth: how many directories down. The search stops at 3.
 * Returns the first test script, or null.
 */
const NESTED_PKG_SKIP = new Set([
  "node_modules", "dist", "build", "examples", "example", "docs", "fixtures", "templates", "vendor", "coverage",
]);

function findNestedPackageTest(dir: string, depth: number): string | null {
  if (depth > 3) return null;
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return null;
  }
  for (const name of entries) {
    if (NESTED_PKG_SKIP.has(name) || name.startsWith(".")) continue;
    const path = join(dir, name);
    let info;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    const script = readTestScript(join(path, "package.json"));
    if (script !== null) return script;
    const nested = findNestedPackageTest(path, depth + 1);
    if (nested !== null) return nested;
  }
  return null;
}

/**
 * Whether the recipe runs a thinner slice than the repo's own test scripts.
 *
 * declared: the scripts the repo already has. An empty list means the repo
 * declares none, and the check does not apply.
 * actual: the recipe's commands.test.
 * Returns a sentence when the recipe skips a declared suite or narrows one
 * with a file or a filter. Null when it runs each declared script whole.
 */
const CONFIG_FLAGS = new Set(["-c", "--config", "--jest-config", "--setupFiles", "--tsconfig", "--project"]);

export function thinnerTest(declared: readonly string[], actual: string | null): string | null {
  if (declared.length === 0) return null;
  if (actual === null || actual.trim() === "") return "the repo has a test script and the recipe does not run it";
  const cmd = actual.trim();
  for (const one of declared) {
    if (!cmd.includes(one) && !coversPackageTest(cmd, one)) {
      return "the recipe runs a thinner slice than the repo's own test script";
    }
  }
  // `-k`/`-m` narrow a run only when they are the test runner's own flags:
  // `python -m pytest` names the runner, it does not filter it. Drop the
  // interpreter's module flag before judging.
  const runnerArgs = cmd.replace(/(^|[\s;&|(])(?:[^\s;&|()]*[/\\])?(?:python[\d.]*|py(?:\s+-\d[\d.]*)?)\s+-m\s+(?=\S)/g, "$1");
  if (/ -- |(?:^|\s)(?:-k|-m|--filter)\s/.test(runnerArgs)) return "the recipe runs a thinner slice than the repo's own test script";
  const tokens = runnerArgs.split(/\s+/);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? "";
    const prev = i > 0 ? (tokens[i - 1] ?? "") : "";
    if (CONFIG_FLAGS.has(prev) || /^--config=/.test(tok)) continue;
    if (/\.(py|ts|tsx|js|jsx|go|rb)$/.test(tok) || /\/(tests?|__tests__)\//.test(tok)) {
      return "the recipe runs a thinner slice than the repo's own test script";
    }
  }
  return null;
}

/**
 * Whether a package-manager test command runs the declared script, either as
 * the whole command or as one segment of a compound command (e.g.
 * `pytest && (cd frontend && npm test)`).
 *
 * @param cmd The recipe's `commands.test`.
 * @param declared One declared test script from the repository, such as `"vitest run"`.
 * @returns True when a shell segment invokes `npm|pnpm|yarn|bun [run] test` without a `--` filter.
 */
function coversPackageTest(cmd: string, declared: string): boolean {
  if (declared === "pytest" || declared === "go test ./..." || declared === "cargo test") return false;
  if (cmd.includes(" -- ")) return false;
  return /(?:^|&&|;|\()\s*(?:cd\s+[^&;()]+\s*&&\s*)?(npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?=$|\s|\)|;|&&)/.test(cmd);
}

/**
 * Whether a secret value can only be reached from the person's computer.
 *
 * value: one value from FACTORY_SANDBOX_ENV. The value is not logged.
 * Returns true for localhost, loopback, and a file on their disk.
 */
export function isMachineOnly(value: string): boolean {
  const v = value.toLowerCase();
  if (v.includes("localhost") || v.includes("127.0.0.1") || v.includes("0.0.0.0") || v.includes("host.docker.internal")) return true;
  if (v.startsWith("file://") || v.startsWith("/users/") || v.startsWith("/home/") || v.startsWith("/tmp/")) return true;
  if (/^[a-z]:[\\/]/i.test(v)) return true;
  return false;
}

/**
 * Names whose machine-only value was copied into the app unchanged.
 *
 * A loopback address is fine when this boot starts something on that port:
 * `NEXTAUTH_URL=http://localhost:3000` is right when the app listens on 3000,
 * and a database URL on 5432 is right when the recipe starts a database
 * there. Only an address nobody here started points at their computer.
 *
 * secret: the parsed FACTORY_SANDBOX_ENV. Values are not included in the result.
 * env: the environment the recipe gives the app.
 * started: ports this boot listens on (the app and the services), from
 * `startedPorts`. Empty when the caller does not know.
 * Returns the names. An empty list means every machine-only value was replaced.
 */
export function localValuesLeft(
  secret: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>,
  started: ReadonlySet<number> = new Set(),
  explicitSelfLoopback: ReadonlySet<string> = new Set(),
): readonly string[] {
  const left: string[] = [];
  for (const [name, value] of Object.entries(secret)) {
    if (!isMachineOnly(value)) continue;
    if (env[name] !== value) continue;
    if (onlyStartedLoopback(value, started)) continue;
    if (explicitSelfLoopback.has(name) && isPureLoopbackUrl(value)) continue;
    left.push(name);
  }
  return left.sort();
}

/**
 * Whether a value is strictly a localhost/127.0.0.1/0.0.0.0 URL (never a local file path or host.docker.internal).
 *
 * @param value - Candidate environment variable value.
 * @returns True when the value is a loopback URL without local filesystem references.
 */
function isPureLoopbackUrl(value: string): boolean {
  const v = value.toLowerCase().trim();
  if (v.includes("host.docker.internal") || v.startsWith("file://") || /^[a-z]:[\\/]/i.test(v)) return false;
  if (v.startsWith("/users/") || v.startsWith("/home/") || v.startsWith("/tmp/")) return false;
  return /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(?:\/|$)/.test(v);
}

/**
 * The loopback ports a value names, so a writer can be told which ones to start.
 *
 * value: a machine-only value from the secret. It is not returned.
 * Returns the port numbers after localhost, 127.0.0.1 or 0.0.0.0, in order,
 * without repeats.
 */
export function loopbackPorts(value: string): readonly number[] {
  const found = [...value.toLowerCase().matchAll(/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)/g)].map((m) => Number(m[1]));
  return [...new Set(found)];
}

/**
 * Ports this boot listens on.
 *
 * manifest: the recipe. Its app URL, optional `app_ports`, and each service's
 *   `port` + `extra_ports` all count as started loopback ports.
 * Returns the port numbers.
 */
export function startedPorts(manifest: Pick<SandboxManifest, "app_url" | "app_ports" | "services"> & { readonly use?: SandboxManifest["use"] }): ReadonlySet<number> {
  const ports = new Set<number>();
  for (const svc of manifest.services) {
    ports.add(svc.port);
    for (const extra of svc.extra_ports ?? []) ports.add(extra);
  }
  for (const extra of manifest.app_ports ?? []) ports.add(extra);
  // Every address a way of using the product is reached at counts. A product
  // with no address adds nothing: only the services count.
  const addresses = [manifest.app_url ?? "", ...waysOf({ app_url: manifest.app_url ?? null, commands: { run: null }, ...(manifest.use === undefined ? {} : { use: manifest.use }) }).map((w) => w.address ?? "")];
  for (const address of addresses) {
    try {
      const url = new URL(address);
      if (url.port !== "") ports.add(Number(url.port));
    } catch {
      // not an address
    }
  }
  return ports;
}

/**
 * Whether a value's only machine-only part is loopback on a started port.
 *
 * value: a machine-only value from the secret.
 * started: ports this boot listens on.
 * Returns true when it names loopback hosts with explicit ports and every
 * such port is started. A file path, `host.docker.internal`, or a loopback
 * address with a port nobody started returns false.
 */
function onlyStartedLoopback(value: string, started: ReadonlySet<number>): boolean {
  const v = value.toLowerCase();
  if (v.includes("host.docker.internal") || v.startsWith("file://") || /^[a-z]:[\\/]/i.test(v)) return false;
  if (v.startsWith("/users/") || v.startsWith("/home/") || v.startsWith("/tmp/")) return false;
  const hits = [...v.matchAll(/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)/g)];
  const loopbackWords = (v.match(/localhost|127\.0\.0\.1|0\.0\.0\.0/g) ?? []).length;
  if (hits.length === 0 || hits.length !== loopbackWords) return false;
  return hits.every((m) => started.has(Number(m[1])));
}

/**
 * Configuration files that still contain a machine-only secret value.
 *
 * root: the checkout. node_modules and .git are not read.
 * secret: the parsed blob. The result names the key, never the value.
 * Returns the names whose value still appears in a config file.
 */
export function localValuesInConfig(root: string, secret: Readonly<Record<string, string>>): readonly string[] {
  const wanted = Object.entries(secret).filter(([, value]) => isMachineOnly(value) && value.length >= 8);
  if (wanted.length === 0) return [];
  const hit = new Set<string>();
  const consider = (text: string): void => {
    for (const [name, value] of wanted) {
      if (text.includes(value)) hit.add(name);
    }
  };
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const isCheckedDotEnv = /^\.env($|\.(?!local$|development\.local$))/i.test(name);
      if (name === "node_modules" || name === ".git" || name === ".next" || name === "dist" || (name.startsWith(".") && !isCheckedDotEnv)) continue;
      const path = join(dir, name);
      let info;
      try {
        info = statSync(path);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        walk(path, depth + 1);
        continue;
      }
      if (info.size > 500_000) continue;
      if (!/(\.env|compose\.ya?ml|next\.config\.|appsettings.*\.json|settings\.py)$/i.test(name) && name !== "docker-compose.yml") continue;
      if (/\.example$|\.sample$|\.template$/i.test(name)) continue;
      try {
        consider(readFileSync(path, "utf8"));
      } catch { /* unreadable */ }
    }
  };
  walk(root, 0);
  return [...hit].sort();
}

/**
 * Stack-agnostic seeded-store check.
 *
 * Uses only the manifest's own structural declarations (zero hardcoded DB
 * product names): when a recipe declares a database service dependency
 * (`kind: "database"`, `stand_in: "service"`) it must seed it, and whenever
 * `commands.seed` is declared at least one dependency probe must assert
 * seeded data via `expect_text`.
 *
 * @param manifest The sandbox recipe.
 * @returns An error sentence when a database lacks a seed or a seed has no verifying probe, otherwise null.
 */
export function storeMarkerProblem(manifest: SandboxManifest): string | null {
  const hasDbService = (manifest.dependencies ?? []).some(
    (d) => d.kind === "database" && d.stand_in === "service",
  );
  if (!hasDbService) return null;
  if (manifest.commands.seed == null || manifest.commands.seed.trim() === "") {
    return "this boot starts a database service but does not seed it";
  }
  const shown = (manifest.dependencies ?? []).some((d) => (d.probe?.expect_text ?? "").trim() !== "");
  if (!shown) return "this boot starts a database service, and its seed must write a marker verified by a probe's expect_text";
  return null;
}

/**
 * Browser-bundle names that are not in the recipe, and a build that would miss them.
 *
 * @param manifest The sandbox recipe.
 * @param root The checkout, scanned for names the client reads.
 * @returns One sentence when a public name is missing or the recipe has no build, otherwise null.
 */
export function clientBuildProblem(manifest: SandboxManifest, root: string): string | null {
  const scan = scanConfigNames(root);
  const client = [...scan.names.keys()].filter((name) => isClientName(name)).sort();
  if (client.length === 0) return null;
  const present = new Set(manifest.env.map((e) => e.name));
  const missing = client.filter((name) => !present.has(name));
  if (missing.length > 0) return `the browser bundle reads ${missing.join(", ")} and the recipe does not set them at build`;
  if (manifest.commands.build == null || manifest.commands.build.trim() === "") {
    return `the browser bundle reads ${client.join(", ")} and the recipe has no build command`;
  }
  return null;
}

/**
 * Validate structural integrity of declared stubs in the manifest.
 *
 * Stateful local HTTP/HTTPS stubs (served via `stubs.ts` TLS/CA interception)
 * and build-time stubs are always permitted regardless of tech stack or
 * fake-key flags. Enforces only structural validity:
 *   1. Any runtime stub declaring `hosts[]` must declare both `command` and `port`.
 *   2. When the checkout has a `.factory/sandbox` folder, every stub's `path`
 *      must exist on disk (relative to `.factory/sandbox/` or repo root).
 *
 * @param manifest The sandbox recipe.
 * @param root The repository checkout root.
 * @returns List of structural stub problem sentences (empty when valid).
 */
export function stubPolicyProblem(manifest: SandboxManifest, root: string): readonly string[] {
  const problems: string[] = [];
  const stubs = manifest.stubs ?? [];
  if (stubs.length === 0) return problems;
  const hasSandboxDir = existsSync(join(root, ".factory", "sandbox"));
  for (const stub of stubs) {
    if ((stub.hosts ?? []).length > 0 && (stub.start === undefined || stub.start.trim() === "" || stub.port === undefined)) {
      problems.push(`stub "${stub.name}" declares hosts to intercept but is missing a runnable start command or port`);
    }
    if (hasSandboxDir && typeof stub.path === "string" && stub.path.trim() !== "") {
      const underSandbox = join(root, ".factory", "sandbox", stub.path);
      const underRoot = join(root, stub.path);
      if (!existsSync(underSandbox) && !existsSync(underRoot)) {
        problems.push(`stub "${stub.name}" points to missing file "${stub.path}"`);
      }
    }
  }
  return problems;
}

/**
 * Anti-defeatism Gate 1 (pure set difference, zero hardcoded key names):
 * detect dev/test keys present in `FACTORY_SANDBOX_ENV` that the repo's own
 * code reads, yet the recipe silently ignored or downgraded to `kind: "inert"`.
 *
 * Machine-only values (localhost URLs, local disk paths) and built-in runner
 * variables are excluded. Secret values are never included in error messages.
 *
 * @param manifest The sandbox recipe.
 * @param root The repository checkout root, scanned for literal env var reads.
 * @param secret Parsed key/value pairs from `FACTORY_SANDBOX_ENV`.
 * @returns One sentence naming ignored/downgraded keys, or null when all applicable keys are wired.
 */
/**
 * Read variable names the user explicitly marked `fake` or `ignore` in `.factory/env-decisions.json`.
 *
 * @param root - Repository checkout root.
 * @returns Set of variable names that the user chose not to wire as real dev credentials.
 */
function excludedByDecisions(root: string): ReadonlySet<string> {
  const path = join(root, ".factory", "env-decisions.json");
  if (!existsSync(path)) return new Set();
  try {
    const decisions = parseDecisions(JSON.parse(readFileSync(path, "utf8")) as unknown);
    return new Set([...decisions.fake, ...decisions.ignore]);
  } catch {
    return new Set();
  }
}

export function unusedSandboxKeysProblem(
  manifest: SandboxManifest,
  root: string,
  secret: Readonly<Record<string, string>>,
  fake: readonly string[] | null = null,
): string | null {
  const decisionSkipped = excludedByDecisions(root);
  const explicitlySkipped = new Set([...decisionSkipped, ...(fake ?? [])]);
  const entries = Object.entries(secret).filter(
    ([name, value]) =>
      value.trim() !== "" && !isBuiltinSkip(name) && !isMachineOnly(value) && !explicitlySkipped.has(name),
  );
  if (entries.length === 0) return null;
  const repoNames = scanConfigNames(root).names;
  if (repoNames.size === 0) return null;
  const wiredSecrets = new Set(
    manifest.env
      .filter((e) => typeof e.secret === "string" && e.secret.trim() !== "" && e.kind !== "inert")
      .map((e) => e.secret!),
  );
  const wiredByName = new Set(
    manifest.env
      .filter((e) => e.kind !== "inert" && (e.secret !== undefined || (e.value !== undefined && e.value.trim() !== "")))
      .map((e) => e.name),
  );
  const ignored: string[] = [];
  for (const [name] of entries) {
    if (!repoNames.has(name)) continue;
    if (wiredSecrets.has(name)) continue;
    // Allow explicit non-inert self/service override only if it wasn't downgraded to inert;
    // if absent completely or marked inert while a real dev key is in FACTORY_SANDBOX_ENV, reject.
    const existing = manifest.env.find((e) => e.name === name);
    if (existing === undefined || existing.kind === "inert" || !wiredByName.has(name)) {
      ignored.push(name);
    }
  }
  if (ignored.length === 0) return null;
  ignored.sort();
  return `FACTORY_SANDBOX_ENV provides dev key(s) read by this repo that the recipe ignored or marked inert: ${ignored.join(", ")}`;
}

const COMPOSE_FILENAMES = new Set([
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
]);

const COMPOSE_SKIP_DIRS = new Set([
  "node_modules", ".git", ".factory", ".next", "dist", "build", "vendor", ".venv", "venv", "target",
]);

/**
 * Locate Compose files structurally within a repository checkout (up to depth 3).
 *
 * @param root Repository checkout root.
 * @returns Absolute paths to discovered Compose files.
 */
function findComposeFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 3) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (COMPOSE_SKIP_DIRS.has(name) || name.startsWith(".")) continue;
      const full = join(dir, name);
      let info;
      try {
        info = statSync(full);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        walk(full, depth + 1);
      } else if (info.isFile() && COMPOSE_FILENAMES.has(name.toLowerCase())) {
        found.push(full);
      }
    }
  };
  walk(root, 0);
  return found.sort();
}

/**
 * Extract container ports published by a Compose service entry.
 *
 * @param rawPorts Value of the `ports` field from a Compose service YAML object.
 * @returns Numeric host/container ports referenced by the service.
 */
function composeServicePorts(rawPorts: unknown): number[] {
  if (!Array.isArray(rawPorts)) return [];
  const ports: number[] = [];
  for (const item of rawPorts) {
    if (typeof item === "number" && Number.isFinite(item)) {
      ports.push(item);
    } else if (typeof item === "string") {
      const nums = item.match(/\d+/g);
      if (nums !== null) {
        for (const n of nums) {
          const parsed = Number(n);
          if (parsed > 0 && parsed <= 65535) ports.push(parsed);
        }
      }
    } else if (item !== null && typeof item === "object") {
      const target = (item as { target?: unknown; published?: unknown }).target;
      const published = (item as { published?: unknown }).published;
      for (const candidate of [target, published]) {
        const parsed = Number(candidate);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 65535) ports.push(parsed);
      }
    }
  }
  return [...new Set(ports)];
}

/**
 * Flatten a Compose `command` or `entrypoint` field into a single string.
 *
 * @param value String or string-array YAML field.
 * @returns Joined command text, or empty string when absent.
 */
function composeCommandText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((x) => typeof x === "string").join(" ");
  return "";
}

/**
 * Anti-defeatism Gate 2 (pure Compose YAML topology, zero hardcoded image names):
 * ensure backing container services and background worker services declared in
 * the repository's Compose files are started in the recipe or accounted for
 * with a non-defeatist technical reason in `dropped[]`.
 *
 * @param manifest The sandbox recipe.
 * @param root The repository checkout root.
 * @returns One sentence listing unaccounted Compose services, or null when all are covered.
 */
export function droppedComposeServicesProblem(manifest: SandboxManifest, root: string): string | null {
  const files = findComposeFiles(root);
  if (files.length === 0) return null;

  const manifestServiceNames = new Set(manifest.services.map((s) => s.name.toLowerCase()));
  const manifestImageBases = new Set(
    manifest.services.map((s) => s.image.toLowerCase().split(":")[0] ?? ""),
  );
  const manifestPorts = startedPorts(manifest);
  const runCmd = [manifest.commands.run ?? "", ...waysOf(manifest).map((w) => w.start ?? "")].join(" ").toLowerCase();
  const droppedEntries = manifest.dropped ?? [];

  const isJustifiedDropped = (serviceName: string): boolean => {
    const re = new RegExp(`\\b${serviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    return droppedEntries.some((d) => {
      if (!re.test(d.what)) return false;
      // A defeatist "not needed to render" or "offline" excuse never counts as a valid justification.
      return !DEFEATIST_EXCUSE_PATTERNS.some((p) => p.test(d.why));
    });
  };

  const missing: string[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    let doc: unknown;
    try {
      doc = parseYaml(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (doc === null || typeof doc !== "object" || Array.isArray(doc)) continue;
    const services = (doc as { services?: unknown }).services;
    if (services === null || typeof services !== "object" || Array.isArray(services)) continue;

    for (const [svcName, rawSvc] of Object.entries(services as Record<string, unknown>)) {
      if (rawSvc === null || typeof rawSvc !== "object" || Array.isArray(rawSvc)) continue;
      const lowerName = svcName.toLowerCase();
      if (seen.has(lowerName)) continue;

      const svc = rawSvc as Record<string, unknown>;
      const image = typeof svc["image"] === "string" ? svc["image"].trim() : "";
      const hasBuild = svc["build"] !== undefined;
      const ports = composeServicePorts(svc["ports"]);
      const cmdText = composeCommandText(svc["command"]);
      const entryText = composeCommandText(svc["entrypoint"]);

      // Skip one-shot init containers (no published ports + explicit exit 0 or init-style entrypoint).
      if (ports.length === 0 && (/\bexit\s+0\b/i.test(entryText) || /\bexit\s+0\b/i.test(cmdText))) {
        continue;
      }

      if (image !== "" && !hasBuild) {
        // External backing container service (database, queue, object store, cache, broker, etc.).
        seen.add(lowerName);
        const imageBase = image.toLowerCase().split(":")[0] ?? "";
        const matched =
          manifestServiceNames.has(lowerName) ||
          (imageBase !== "" && manifestImageBases.has(imageBase)) ||
          ports.some((p) => manifestPorts.has(p));
        if (!matched && !isJustifiedDropped(svcName)) {
          missing.push(svcName);
        }
      } else if (hasBuild && ports.length === 0 && cmdText.trim() !== "") {
        // Secondary built service with no exposed ports and an explicit command (background worker).
        // Skip if its command is already launched in commands.run (matching distinctive command tokens).
        seen.add(lowerName);
        const distinctiveTokens = cmdText
          .toLowerCase()
          .split(/\s+/)
          .filter((tok) => tok.length >= 6 && !tok.startsWith("-") && !["python", "python3", "uvicorn", "bundle", "dotnet"].includes(tok));
        const runningInApp =
          runCmd.includes(lowerName) ||
          distinctiveTokens.some((tok) => runCmd.includes(tok));
        if (!runningInApp && !isJustifiedDropped(svcName)) {
          missing.push(svcName);
        }
      }
    }
  }

  if (missing.length === 0) return null;
  missing.sort();
  return `docker-compose declares backing/worker service(s) that the recipe dropped without a valid technical reason: ${missing.join(", ")}`;
}

const DEFEATIST_EXCUSE_PATTERNS: readonly RegExp[] = [
  /\b(no egress|without egress|cannot run offline|minted offline|hosts are unreachable|is not reachable|are not reachable|unreachable in the sandbox)\b/i,
  /\bnot needed to render\b/i,
  /\bthird parties not stubbed\b/i,
];

const NO_KEYS_EXCUSE_PATTERN = /\b(no provider keys|no owner credentials|keys unset)\b/i;

/**
 * Anti-defeatism Gate 3 (factory self-contract check, zero vendor names):
 * reject provably false excuses about the factory's own runtime environment
 * (such as claiming "no egress", "cannot run offline", "not needed to render",
 * "third parties not stubbed", or "no provider keys" when `FACTORY_SANDBOX_ENV`
 * actually contains keys). Also rejects a refused host with no word on what
 * the person sees, or one listed in both `egress` and `egress_refused`.
 *
 * @param manifest The sandbox recipe.
 * @param secret Parsed key/value pairs from `FACTORY_SANDBOX_ENV`.
 * @returns List of problem sentences identifying each defeatist excuse.
 */
export function defeatistExcuseProblem(
  manifest: SandboxManifest,
  secret: Readonly<Record<string, string>> = {},
): readonly string[] {
  const problems: string[] = [];
  const hasRealSecretKeys = Object.entries(secret).some(
    ([name, value]) => value.trim() !== "" && !isBuiltinSkip(name) && !isMachineOnly(value),
  );
  const checkField = (label: string, text: string | null | undefined): void => {
    if (typeof text !== "string" || text.trim() === "") return;
    for (const pattern of DEFEATIST_EXCUSE_PATTERNS) {
      const m = pattern.exec(text);
      if (m !== null) {
        problems.push(`${label} uses a false/defeatist excuse ("${m[0]}"): the sandbox has outbound egress, supports Docker services/workers, and supports local stateful stubs via stubs.ts`);
        break;
      }
    }
    if (hasRealSecretKeys) {
      const m = NO_KEYS_EXCUSE_PATTERN.exec(text);
      if (m !== null) {
        problems.push(`${label} claims "${m[0]}", but FACTORY_SANDBOX_ENV provides dev keys that can be wired via secret references`);
      }
    }
  };

  checkField("tier_reason", manifest.tier_reason);
  for (const d of manifest.dropped ?? []) {
    checkField(`dropped["${d.what}"].why`, d.why);
  }
  for (const dep of manifest.dependencies ?? []) {
    checkField(`dependencies["${dep.name}"].why`, dep.why);
  }
  for (const ne of manifest.capabilities?.not_exercised ?? []) {
    checkField(`capabilities.not_exercised["${ne.what}"].why`, ne.why);
  }
  for (const r of manifest.egress_refused ?? []) {
    checkField(`egress_refused["${r.host}"].seen_by_person`, r.seen_by_person);
    if (((manifest as { egress?: readonly string[] }).egress ?? []).includes(r.host)) {
      problems.push(`${r.host} is in both egress and egress_refused; a host is either reached or refused, so keep it in one`);
    }
  }
  return problems;
}

/**
 * Reasons the recipe is not ready that can be seen without the secret blob.
 *
 * Runs in both `bsf sandbox check` (local pre-flight), `bsf setup submit`, and
 * `bootProblems` (CI trial): thinner test checks, seeded-store checks,
 * client-build env checks, structural stub checks, Compose service parity, and
 * false factory-runtime excuses.
 *
 * @param manifest The sandbox recipe.
 * @param root The checkout, for declared test scripts, client names, and Compose files.
 * @returns One sentence per problem.
 */
export function staticRecipeProblems(manifest: SandboxManifest, root: string): readonly string[] {
  const problems: string[] = [];
  const thin = thinnerTest(repoTestCommands(root), manifest.commands.test);
  if (thin !== null) problems.push(thin);
  const marker = storeMarkerProblem(manifest);
  if (marker !== null) problems.push(marker);
  const client = clientBuildProblem(manifest, root);
  if (client !== null) problems.push(client);
  problems.push(...stubPolicyProblem(manifest, root));
  const compose = droppedComposeServicesProblem(manifest, root);
  if (compose !== null) problems.push(compose);
  problems.push(...defeatistExcuseProblem(manifest));
  return problems;
}

/**
 * Every reason the recipe is not ready to boot, including checks that compare
 * against `FACTORY_SANDBOX_ENV` key names (without ever logging secret values).
 *
 * @param manifest The sandbox recipe.
 * @param root The repository checkout root.
 * @param secret Parsed `FACTORY_SANDBOX_ENV`. Values are never returned.
 * @param _fake Retained for signature compatibility; local stubs are no longer gated on fake-key flags.
 * @returns One sentence per problem.
 */
export function bootProblems(
  manifest: SandboxManifest,
  root: string,
  secret: Readonly<Record<string, string>>,
  fake: readonly string[] | null = null,
): readonly string[] {
  const problems: string[] = [];
  problems.push(...pastedSecrets(manifest.env));
  problems.push(...staticRecipeProblems(manifest, root));
  problems.push(...waysWithoutStart(manifest));
  const env = resolveNames(manifest, secret);
  const explicitSelfLoopback = new Set(
    manifest.env
      .filter((e) => e.kind === "self" && e.value !== undefined && e.secret === undefined)
      .map((e) => e.name),
  );
  const left = [
    ...new Set([
      ...localValuesLeft(secret, env, startedPorts(manifest), explicitSelfLoopback),
      ...localValuesInConfig(root, secret),
    ]),
  ];
  if (left.length > 0) problems.push(`these values only work on the person's computer and were not replaced: ${left.join(", ")}`);
  const unused = unusedSandboxKeysProblem(manifest, root, secret, fake);
  if (unused !== null) problems.push(unused);
  // Re-run excuse check with secret context so "no provider keys" is caught when FACTORY_SANDBOX_ENV is non-empty.
  for (const p of defeatistExcuseProblem(manifest, secret)) {
    if (!problems.includes(p)) problems.push(p);
  }
  return problems;
}

/**
 * A way of using the product that is reached at a web address has to say how
 * to start what answers there. The trial starts a way only from its own
 * `start`; a recipe whose way has an address and an empty start passed the
 * check and then failed three boots before anyone saw why.
 *
 * @param manifest The sandbox recipe.
 * @returns One sentence per way that has an address and no start.
 */
export function waysWithoutStart(manifest: SandboxManifest): readonly string[] {
  if (manifest.use === undefined) return [];
  // An address a service answers at (a container the recipe starts) needs no start of its own.
  const servicePorts = new Set<number>(manifest.services.flatMap((svc) => [svc.port, ...(svc.extra_ports ?? [])]));
  const servedBy = (address: string): boolean => {
    try {
      return servicePorts.has(Number(new URL(address).port));
    } catch {
      return false;
    }
  };
  return waysOf(manifest)
    .filter((w) => w.address !== null && !servedBy(w.address) && (w.start === null || w.start.trim() === ""))
    .map((w) => `the way "${w.name}" is reached at ${w.address} but has no \`start\`, so the trial never starts anything there. Put the command that starts it in \`use.ways[].start\` (the recipe's commands.run is not used when ways are written).`);
}

/**
 * The environment the recipe gives the app.
 *
 * @param manifest The sandbox recipe. A secret field is looked up by name.
 * @param secret The parsed secret blob.
 * @returns The resolved environment map.
 */
function resolveNames(manifest: SandboxManifest, secret: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const entry of manifest.env) {
    if (entry.value !== undefined) env[entry.name] = entry.value;
    else if (entry.secret !== undefined && secret[entry.secret] !== undefined) env[entry.name] = secret[entry.secret] ?? "";
  }
  return env;
}

/**
 * Journeys on the finish line that the boot did not click.
 *
 * @param list The journey list markdown.
 * @param probed Names or paths the boot actually requested.
 * @returns Headings that were not clicked.
 */
export function unclickedJourneys(list: string, probed: readonly string[]): readonly string[] {
  const needles = probed.map((p) => p.toLowerCase());
  return finishLineJourneys(list).filter((heading) => {
    const h = heading.toLowerCase();
    return !needles.some((p) => p.includes(h) || h.includes(p));
  });
}

/**
 * Headings removed from a journey list that was already accepted.
 *
 * @param original Headings saved when the journey list was first written.
 * @param current The journey list the writer wants to boot.
 * @returns A sentence when a heading is gone, or null when every original heading remains.
 */
export function deletedJourneyProblem(original: readonly string[], current: string): string | null {
  if (original.length === 0) return null;
  const now = new Set(finishLineJourneys(current).map((h) => h.toLowerCase()));
  const gone = original.filter((h) => !now.has(h.toLowerCase()));
  if (gone.length === 0) return null;
  return `a journey was removed from the finish line: ${gone.join(", ")}`;
}

/**
 * Names the running app asked for, and development keys a vendor rejected.
 *
 * log: the boot's output. Secret values are not returned.
 * Returns missing names (the app stopped because they were absent) and
 * rejected names (the vendor refused the development key). Either list
 * sends the person back to the screen. The writer is not asked to invent
 * the value.
 */
export function namesFromBootLog(log: string): { readonly missing: readonly string[]; readonly rejected: readonly string[] } {
  const missing = new Set<string>();
  const rejected = new Set<string>();
  const name = "([A-Za-z_][A-Za-z0-9_]*)";
  const missingRes = [
    new RegExp(`(?:missing|undefined|unset) (?:required )?(?:environment |env )?(?:variable |var )?["']?${name}`, "gi"),
    new RegExp(`environment variable ["']?${name}["']? (?:is )?(?:not set|missing|required)`, "gi"),
    new RegExp(`KeyError: ['"]${name}['"]`, "g"),
    new RegExp(`\\b${name}\\b is not set`, "gi"),
  ];
  for (const re of missingRes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(log)) !== null) {
      const found = m[1];
      if (found !== undefined) missing.add(found);
    }
  }
  const rejectedRes = [
    new RegExp(`(?:invalid|rejected|unauthorized) (?:api )?key(?: for)? ["']?${name}`, "gi"),
    new RegExp(`${name}[^\\n]{0,80}(?:invalid api key|key was rejected|401)`, "gi"),
  ];
  for (const re of rejectedRes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(log)) !== null) {
      const found = m[1];
      if (found !== undefined && /KEY|SECRET|TOKEN/i.test(found)) rejected.add(found);
    }
  }
  return { missing: [...missing].sort(), rejected: [...rejected].sort() };
}
