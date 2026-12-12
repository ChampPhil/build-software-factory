#!/usr/bin/env node
/**
 * Derive the host-access variant of each role that runs the app.
 *
 * gh-aw fixes the agent's network posture at compile time, and the default
 * posture gives the agent no route to the runner. A repo whose sandbox needs
 * the runner — services, or stubs at a third party's own address — has its
 * app started there (bsf sandbox start, which serves it on HOST_APP_PORT) and
 * needs the agent to reach it. That takes the docker-sudo-iptables runtime
 * and that one port, which is a weaker isolation, so it is a separate
 * compiled workflow chosen per run from the frozen manifest, never the
 * default. The factory App cannot write workflows, so both variants ship.
 *
 *   node scripts/host-variants.mjs            write templates/workflows/*-host.md
 *   node scripts/host-variants.mjs --check    exit 1 if they are out of date
 *
 * A role's prompt is not in its workflow file: the workflow imports it from
 * templates/bsf/ (installed as .github/bsf/), so a release can change a prompt
 * without changing a workflow file. A host variant has the same prompt as its
 * base, so it imports the base's file.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const HOST_APP_PORT = 8787;
/** The app, then up to six services forwarded for the agent's own shell. */
export const HOST_PORTS = [8787, 8788, 8789, 8790, 8791, 8792, 8793];
export const ROLES = ["builder", "verifier"];
/** The browser server on the runner (`bsf browser serve`), which the agent's playwright-cli connects to. */
export const BROWSER_PORT = 8794;
/** The restart endpoint on the runner (`bsf sandbox control`), which `bsf sandbox restart --set` calls. */
export const CONTROL_PORT = 8795;
const START = /    run: bsf sandbox start --serve(?: --app-may-be-down)?\n/;
const BROWSER_STEP = [
  "  # Host-access variant: the browser runs on the runner too, beside the app",
  "  # and outside the agent's firewall, so it reaches whatever the app calls",
  "  # (factory.yaml sandbox.open_network; off, this leaves the browser alone).",
  "  - name: Run the browser on the runner",
  "    shell: bash",
  "    run: bsf browser serve",
  "",
].join("\n");
const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../templates/workflows");
/** Where each role's prompt lives, one file per role; the installed copy is .github/bsf/. */
const BSF_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../templates/bsf");

export function hostVariant(source, role) {
  const end = source.indexOf("\n---\n", 4);
  if (!source.startsWith("---\n") || end < 0) throw new Error(`${role}: no frontmatter`);
  let fm = source.slice(0, end);
  const body = source.slice(end);
  const at = fm.indexOf("\nsandbox:\n  agent:\n");
  if (at < 0) throw new Error(`${role}: no sandbox.agent block`);
  // Drop any runtime line the base has; the variant states its own.
  fm = fm.replace(/\n    runtime: [^\n]*/, "");
  const insert =
    "\nsandbox:\n  agent:\n" +
    "    # Host-access variant, derived by runner/scripts/host-variants.mjs: the app\n" +
    "    # runs on the runner with its services and stubs, and these are the only\n" +
    "    # ports the agent may reach there. Chosen only when the frozen manifest\n" +
    "    # needs the runner; it is weaker isolation, and setup says so.\n" +
    "    runtime: docker-sudo-iptables\n" +
    `    allow-host-ports: [${[...HOST_PORTS, BROWSER_PORT, CONTROL_PORT].join(", ")}]\n`;
  fm = fm.replace("\nsandbox:\n  agent:\n", insert);
  if (fm.split(new RegExp(START.source, "g")).length !== 2) throw new Error(`${role}: expected one "bsf sandbox start --serve" step`);
  fm = fm.replace(START, (line) => line + BROWSER_STEP);
  // playwright-cli reads its browser settings from the folder it is run in.
  // An agent that changes folder (to keep its recordings together, say) would
  // get the container's own browser, with the app's origin not secure. The
  // variable names the checkout's file whatever the folder.
  const engineEnv = /(\nengine:\n[\s\S]*?\n  env:\n)/;
  if (!engineEnv.test(fm)) throw new Error(`${role}: no engine.env block`);
  fm = fm.replace(engineEnv, "$1    PLAYWRIGHT_MCP_CONFIG: ${{ github.workspace }}/.playwright/cli.config.json\n");
  // The variant states its own name, derived from the base's, so the two
  // workflows are told apart in the list of runs.
  const named = /^name: ([^\n]+)$/m.exec(fm);
  if (named === null) throw new Error(`${role}: the base role sets no name`);
  fm = fm.replace(named[0], `name: ${named[1]} (host access)`);
  // The prompt is the base's own file, which the body line imports; the
  // variant never has a prompt of its own.
  if (!/\n\n\{\{#runtime-import \.github\/bsf\/factory-role-[a-z-]+\.md\}\}\n$/.test(body)) {
    throw new Error(`${role}: the base role's body is no longer one runtime-import line`);
  }
  return `${fm}${body}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  let stale = 0;

  const outputs = [
    ...ROLES.map((role) => ({ path: join(DIR, `factory-role-${role}-host.md`), make: () => hostVariant(readFileSync(join(DIR, `factory-role-${role}.md`), "utf8"), role) })),
  ];
  for (const { path, make } of outputs) {
    const want = make();
    const have = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (have === want) continue;
    if (check) {
      process.stderr.write(`${path} is out of date: run node runner/scripts/host-variants.mjs\n`);
      stale++;
    } else {
      writeFileSync(path, want);
      process.stdout.write(`wrote ${path}\n`);
    }
  }
  process.exit(stale > 0 ? 1 : 0);
}
