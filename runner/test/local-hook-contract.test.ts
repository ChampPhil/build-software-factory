import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seenPath } from "../src/commands/local-hook.js";
import {
  KILO_PLUGIN_SOURCE,
  PI_EXTENSION_SOURCE,
  installAgent,
  type HookAgent,
  type HookEnv,
} from "../src/commands/local-hook-agents.js";

/**
 * Layer 2: the hook as each agent really runs it.
 *
 * Layer 1 checks the pieces. This checks the whole path: the command or plugin
 * that install writes, started the way the agent starts it, with the input the
 * agent gives it, through the real packed runner in `skill/runner`, ending in
 * the hook durably recording what it judged a correction on the data ref — a
 * handful of calls to `gh` (a stand-in that answers each one the way GitHub's
 * own API would for a ref that does not exist yet, and writes down what it was
 * asked). The hook never opens a run or a PR itself; this only checks that it
 * tried to record, and what it tried to record.
 *
 * What it can and cannot show, said plainly: Claude Code, Cursor and Hermes are
 * driven by their command line; Pi and Kilo Code are driven by loading the file
 * install wrote and calling the function the agent would call. None of this
 * starts the agents themselves. That is layer 3, done by hand on a real machine.
 */

// Starting a real runner, a fake gh and a detached child takes seconds on a slow disk.
vi.setConfig({ testTimeout: 90000, hookTimeout: 90000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLE = join(HERE, "..", "..", "skill", "runner");
const CORRECTION = "no, don't mock the database, use the real one";
const ORDINARY = "add a loading spinner to the export button";
const win = process.platform === "win32";

let root = "";
let home = "";
let repo = "";
let ghDir = "";
let ghLog = "";
let env: HookEnv;
const saved: Record<string, string | undefined> = {};

/**
 * The fake `gh`: a copy of node that, when named gh, logs its call and answers
 * the small, fixed sequence a first write to an empty data ref makes — a ref
 * read (404, nothing there yet), the repository's id, a blob, a tree, a
 * commit, and the graphql move of the ref — with the shapes `DataRefStore`
 * reads, so a real write genuinely lands rather than throwing partway.
 */
function fakeGh(dir: string): void {
  mkdirSync(dir, { recursive: true });
  copyFileSync(process.execPath, join(dir, win ? "gh.exe" : "gh"));
  writeFileSync(
    join(dir, "fake-gh.cjs"),
    `const path = require("node:path"), fs = require("node:fs");
if (/^gh(\\.exe)?$/i.test(path.basename(process.execPath))) {
  let stdin = "";
  try { stdin = fs.readFileSync(0, "utf8"); } catch {}
  const argv = process.argv.slice(1);
  // This binary is a copy of node itself, so running it as "gh api ..." makes
  // node treat "api" as the script to load and resolve it to an absolute
  // path before this ever runs: argv[0] is "/cwd/api", not "api".
  const apiAt = argv.length > 0 && (argv[0] === "api" || argv[0].endsWith("/api") || argv[0].endsWith(String.fromCharCode(92) + "api")) ? 0 : -1;
  let p = "", method = "GET";
  if (apiAt >= 0) {
    for (let i = apiAt + 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "-X") { method = argv[++i]; continue; }
      if (a === "-H" || a === "--jq") { i++; continue; }
      if (a.startsWith("-")) continue;
      p = a; break;
    }
  }
  const ms = Number(process.env.FAKE_GH_DELAY_MS || 0);
  if (ms > 0 && /\\/git\\/ref\\//.test(p)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args: argv, stdin }) + "\\n");
  if (apiAt >= 0 && method === "GET" && /\\/git\\/ref\\//.test(p)) {
    process.stderr.write("HTTP 404: Not Found (https://api.github.com/)");
    process.exit(1);
  }
  if (apiAt >= 0 && p === "graphql") {
    let body = {};
    try { body = JSON.parse(stdin); } catch {}
    const reply = typeof body.query === "string" && body.query.includes("updateRefs")
      ? { data: { updateRefs: { clientMutationId: null } } }
      : { data: { repository: { id: "R_1" } } };
    process.stdout.write(JSON.stringify(reply));
    process.exit(0);
  }
  if (apiAt >= 0 && /\\/git\\/(blobs|trees|commits)$/.test(p)) {
    process.stdout.write(JSON.stringify({ sha: \`fake-\${p.split("/").pop()}-\${Math.random().toString(36).slice(2)}\` }));
    process.exit(0);
  }
  process.stdout.write('{"default_branch":"main"}');
  process.exit(0);
}
`,
  );
}

/** Every blob the fake `gh` was asked to create, decoded: one per attempted recording. */
function recorded(): unknown[] {
  if (!existsSync(ghLog)) return [];
  return readFileSync(ghLog, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as { args: string[]; stdin: string })
    .filter((c) => c.args.some((a) => a.endsWith("/git/blobs")))
    .map((c) => {
      const body = JSON.parse(c.stdin) as { content: string };
      return JSON.parse(Buffer.from(body.content, "base64").toString("utf8")) as unknown;
    });
}

/** Wait for `n` recordings to have arrived, up to `ms`. */
async function waitFor(n: number, ms = 20000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (recorded().length >= n) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Run a command line the way an agent's hook runner would, feeding it `stdin`. */
function runCommand(command: string, stdin: string, extraEnv: Record<string, string> = {}): { out: SpawnSyncReturns<string>; ms: number } {
  const t = Date.now();
  const out = spawnSync(command, { shell: true, input: stdin, encoding: "utf8", env: { ...process.env, ...extraEnv }, timeout: 30000 });
  return { out, ms: Date.now() - t };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-contract-"));
  home = join(root, "home");
  repo = join(root, "My Repo");
  ghDir = join(root, "fakebin");
  ghLog = join(root, "gh.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(repo, ".factory"), { recursive: true });
  cpSync(BUNDLE, join(repo, ".factory", "bin"), { recursive: true });
  fakeGh(ghDir);
  env = {
    home,
    platform: process.platform,
    exists: existsSync,
    onPath: () => false,
    hermesHome: join(home, ".hermes"),
    piHome: join(home, ".pi", "agent"),
    kiloHome: join(home, ".config", "kilo"),
  };
  // The hook runs in this process's environment (Pi, Kilo) or a child's (the
  // rest): either way it sees this home folder and this fake gh, never the real ones.
  for (const k of ["HOME", "USERPROFILE", "PATH", "NODE_OPTIONS", "FAKE_GH_LOG", "FAKE_GH_DELAY_MS", "TMPDIR"]) saved[k] = process.env[k];
  process.env["HOME"] = home;
  process.env["USERPROFILE"] = home;
  process.env["PATH"] = `${ghDir}${delimiter}${process.env["PATH"] ?? ""}`;
  process.env["NODE_OPTIONS"] = `--require ${join(ghDir, "fake-gh.cjs").replace(/\\/g, "/")}`;
  process.env["FAKE_GH_LOG"] = ghLog;
  process.env["TMPDIR"] = join(root, "tmp");
  mkdirSync(process.env["TMPDIR"], { recursive: true });
  for (const a of ["claude-code", "cursor", "pi", "kilo-code", "hermes-agent"] as HookAgent[]) {
    installAgent(a, { env, repo: "o/r", repoPath: repo, at: "2026-11-29T10:00:00Z" });
  }
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("Cursor, as Cursor runs it", () => {
  // Cursor on Windows writes the folder as "/C:/Users/...", as recorded from the real thing.
  const asCursorWrites = (p: string): string => (win ? `/${p.replace(/\\/g, "/")}` : p);
  const payload = (prompt: string, roots = [asCursorWrites(repo)]): string =>
    JSON.stringify({ conversation_id: "c1", generation_id: "g1", prompt, attachments: [], hook_event_name: "beforeSubmitPrompt", workspace_roots: roots });
  const command = (): string => {
    const doc = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8")) as { hooks: { beforeSubmitPrompt: { command: string }[] } };
    return doc.hooks.beforeSubmitPrompt[0]!.command;
  };

  it("answers {continue:true} at once and records a correction afterwards, not before", async () => {
    // The factory call takes five seconds here. Cursor must not wait for it.
    const { out, ms } = runCommand(command(), payload(CORRECTION), { FAKE_GH_DELAY_MS: "5000" });
    expect(out.stdout).toBe('{"continue":true}');
    expect(out.status).toBe(0);
    expect(ms).toBeLessThan(4600);
    await waitFor(1);
    const got = recorded();
    expect(got).toHaveLength(1);
    const entry = (got[0] as { text: string; agent: string }[])[0]!;
    expect(entry.text).toContain("don't mock the database");
    expect(entry.agent).toBe("cursor");
  });

  it("does not record the same correction twice", async () => {
    const until = Date.now() + 10000;
    while (!existsSync(seenPath(home)) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const before = recorded().length;
    runCommand(command(), payload(CORRECTION));
    await new Promise((r) => setTimeout(r, 2500));
    expect(recorded()).toHaveLength(before);
  });

  it("answers {continue:true} and records nothing for an ordinary message", async () => {
    const before = recorded().length;
    const { out } = runCommand(command(), payload(ORDINARY));
    expect(out.stdout).toBe('{"continue":true}');
    await new Promise((r) => setTimeout(r, 1500));
    expect(recorded()).toHaveLength(before);
  });

  it("answers {continue:true} and records nothing from a different folder", async () => {
    const before = recorded().length;
    const { out } = runCommand(command(), payload("no, never use var, use const everywhere in this file", [join(root, "somewhere else")]));
    expect(out.stdout).toBe('{"continue":true}');
    await new Promise((r) => setTimeout(r, 1500));
    expect(recorded()).toHaveLength(before);
  });

  it("answers {continue:true} when the input is garbage", () => {
    const { out } = runCommand(command(), "not json at all");
    expect(out.stdout).toBe('{"continue":true}');
    expect(out.status).toBe(0);
  });
});

describe("Claude Code, as Claude Code runs it", () => {
  const hasBash = spawnSync("bash", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() === "ok";
  it.skipIf(!hasBash)("prints nothing, returns at once and records a correction", async () => {
    const doc = JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8")) as {
      hooks: { UserPromptSubmit: { hooks: { command: string }[] }[] };
    };
    const command = doc.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
    const before = recorded().length;
    const t = Date.now();
    const out = spawnSync("bash", ["-c", command], {
      input: JSON.stringify({ session_id: "s1", prompt: "no, stop adding comments to every line, it is noisy", cwd: repo, hook_event_name: "UserPromptSubmit" }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo.replace(/\\/g, "/"), FAKE_GH_DELAY_MS: "5000" },
      timeout: 30000,
    });
    expect(out.stdout).toBe("");
    expect(out.status).toBe(0);
    expect(Date.now() - t).toBeLessThan(4600);
    await waitFor(before + 1);
    expect(recorded()).toHaveLength(before + 1);
  });
});

/** The command Hermes would read out of its config.yaml. */
function hermesCommand(): string {
  const cfg = parseYaml(readFileSync(join(home, ".hermes", "config.yaml"), "utf8")) as { hooks: { pre_llm_call: { command: string }[] } };
  return cfg.hooks.pre_llm_call[0]!.command;
}

describe("Hermes, as Hermes runs it", () => {
  const python = spawnSync("python", ["--version"], { encoding: "utf8" }).status === 0;
  it.skipIf(!python)("splits the command like shlex, starts it directly, prints nothing and records a correction", async () => {
    const command = hermesCommand();
    // What Hermes does: shlex.split the command, pipe the payload to Popen's stdin.
    const script = [
      "import json, shlex, subprocess, sys",
      "cmd, payload = sys.argv[1], sys.argv[2]",
      "p = subprocess.run(shlex.split(cmd), input=payload, capture_output=True, text=True, timeout=30)",
      "print(json.dumps({'out': p.stdout, 'code': p.returncode}))",
    ].join("\n");
    const payload = JSON.stringify({
      hook_event_name: "pre_llm_call",
      tool_name: null,
      tool_input: null,
      session_id: "h1",
      cwd: repo,
      profile: "default",
      extra: { user_message: "no, don't hand-roll a date parser, use the library we already have", platform: "cli" },
    });
    const before = recorded().length;
    const run = spawnSync("python", ["-c", script, command, payload], { encoding: "utf8", env: { ...process.env, FAKE_GH_DELAY_MS: "5000" }, timeout: 30000 });
    const got = JSON.parse(run.stdout) as { out: string; code: number };
    expect(got.out).toBe("");
    expect(got.code).toBe(0);
    await waitFor(before + 1);
    expect(recorded()).toHaveLength(before + 1);
  });

  it.skipIf(!python)("ignores a message that came from Telegram", async () => {
    const command = hermesCommand();
    const before = recorded().length;
    const payload = JSON.stringify({ hook_event_name: "pre_llm_call", cwd: repo, extra: { user_message: "no, don't ever force push to main, ask me first", platform: "telegram" } });
    const script = "import shlex, subprocess, sys\nsubprocess.run(shlex.split(sys.argv[1]), input=sys.argv[2], text=True, timeout=30)";
    spawnSync("python", ["-c", script, command, payload], { encoding: "utf8", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1500));
    expect(recorded()).toHaveLength(before);
  });
});

/**
 * Load the file install wrote in a separate node process, as the agent would,
 * and call it. A separate process, not an import: the hook finds this person's
 * home folder from the operating system, which a worker thread does not share.
 *
 * - `source`: the extension or plugin text install wrote.
 * - `name`: a file name for it.
 * - `scenario`: what the driver does with the loaded module, as JSON.
 */
function drive(source: string, name: string, scenario: unknown): unknown {
  const file = join(root, `${name}.mjs`);
  writeFileSync(file, source);
  const driver = join(root, "driver.mjs");
  writeFileSync(
    driver,
    `import { pathToFileURL } from "node:url";
const [file, json] = process.argv.slice(2);
const scenario = JSON.parse(json);
const mod = await import(pathToFileURL(file).href);
const out = [];
if (scenario.agent === "pi") {
  const handlers = {};
  mod.default({ on: (n, fn) => { handlers[n] = fn; } });
  out.push(Object.keys(handlers));
  for (const [event, ctx] of scenario.calls) out.push(await handlers.input(event, ctx));
} else {
  out.push(mod.default.id);
  const hooks = await mod.default.server(scenario.ctx);
  out.push(Object.keys(hooks));
  for (const [input, output] of scenario.calls) { await hooks["chat.message"](input, output); out.push(null); }
}
process.stdout.write(JSON.stringify(out));
`,
  );
  const run = spawnSync(process.execPath, [driver, file, JSON.stringify(scenario)], { encoding: "utf8", env: process.env, timeout: 60000 });
  expect(run.stderr).toBe("");
  return JSON.parse(run.stdout);
}

describe("Pi, with its extension loaded the way Pi loads it", () => {
  it("returns {action:'continue'} for every input and records only what was typed interactively", async () => {
    const before = recorded().length;
    const cont = { action: "continue" };
    const out = drive(PI_EXTENSION_SOURCE, "pi-ext", {
      agent: "pi",
      calls: [
        // Typed by the person, in the checkout: the one that counts.
        [{ type: "input", text: "no, don't catch and swallow errors there, let them surface", source: "interactive" }, { cwd: repo }],
        // Injected by another extension: not the person speaking.
        [{ type: "input", text: "no, never use any, don't do that again", source: "extension" }, { cwd: repo }],
        // Typed somewhere the person did not say yes to.
        [{ type: "input", text: "no, never use any, don't do that again", source: "interactive" }, { cwd: join(root, "elsewhere") }],
        // Typed in the checkout but not a correction.
        [{ type: "input", text: ORDINARY, source: "interactive" }, { cwd: repo }],
      ],
    });
    expect(out).toEqual([["input"], cont, cont, cont, cont]);
    await waitFor(before + 1);
    await new Promise((r) => setTimeout(r, 2000));
    expect(recorded()).toHaveLength(before + 1);
  });

  it("never throws, whatever it is given", () => {
    const cont = { action: "continue" };
    const out = drive(PI_EXTENSION_SOURCE, "pi-ext2", {
      agent: "pi",
      calls: [[null, null], [{}, {}], [{ source: "interactive" }, {}], [{ source: "interactive", text: 5 }, {}]],
    });
    expect(out).toEqual([["input"], cont, cont, cont, cont]);
  });
});

describe("Kilo Code, with its plugin loaded the way Kilo loads it", () => {
  it("exports a plugin module with an id and a server, and records only the person's own text", async () => {
    const before = recorded().length;
    const text = (t: string, extra: Record<string, unknown> = {}) => ({ message: {}, parts: [{ type: "text", text: t, ...extra }] });
    const out = drive(KILO_PLUGIN_SOURCE, "kilo-plugin", {
      agent: "kilo",
      ctx: { directory: repo },
      calls: [
        [{ sessionID: "k1" }, text("no, don't use a global for that, pass it in")],
        // Text Kilo wrote itself, or marked ignored, is not the person speaking.
        [{ sessionID: "k1" }, text("no, never use any, don't do that again", { synthetic: true })],
        [{ sessionID: "k1" }, text("no, never use any, don't do that again", { ignored: true })],
        [{ sessionID: "k1" }, { message: {}, parts: [{ type: "file", url: "file:///x" }] }],
        [{ sessionID: "k1" }, text(ORDINARY)],
      ],
    }) as unknown[];
    expect(out.slice(0, 2)).toEqual(["bsf-local-hook", ["chat.message"]]);
    await waitFor(before + 1);
    await new Promise((r) => setTimeout(r, 2000));
    expect(recorded()).toHaveLength(before + 1);
  });

  it("does nothing in a folder the person did not say yes to", async () => {
    const before = recorded().length;
    drive(KILO_PLUGIN_SOURCE, "kilo-plugin2", {
      agent: "kilo",
      ctx: { directory: join(root, "elsewhere") },
      calls: [[{ sessionID: "k2" }, { message: {}, parts: [{ type: "text", text: "no, don't ever use eval, use a parser instead" }] }]],
    });
    await new Promise((r) => setTimeout(r, 2000));
    expect(recorded()).toHaveLength(before);
  });
});