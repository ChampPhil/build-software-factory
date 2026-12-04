import { parse as parseYaml } from "yaml";

/**
 * The contract between a role's prompt and the container its agent runs in.
 *
 * An agent runs inside its own container (gh-aw's AWF). It does not inherit
 * the runner's PATH or the job's environment: it sees what the workflow's
 * `engine.env` passes and what is under `/tmp/gh-aw`. The brainstorm prompt
 * told its agent to run `bsf brainstorm say "$WORK_ITEM" …`, but `bsf` was
 * only on the runner's PATH and `WORK_ITEM` was never passed, so every
 * product request stopped at its first question, and nothing caught it
 * before a person's first request reached that role.
 *
 * The rules, checked by a test over every role template and its compiled lock:
 * - A command the prompt gives the agent runs `bsf` from {@link AGENT_BSF},
 *   never a bare `bsf` (not on the container's PATH) or the checkout's
 *   `.factory/bin/bsf` (code under review, not the trusted runner).
 * - A template whose prompt runs `bsf` stages the trusted runner there.
 * - Every `$VARIABLE` such a command expands is in `engine.env`, and in the
 *   compiled lock, so the agent's shell has it.
 * - A command that talks to GitHub goes through the conversation service:
 *   `engine.env` passes {@link TALK_SOCKET}, and a pre-agent step starts the
 *   service there (`bsf talk start`), which holds the token on the runner.
 * - No credential is passed into the container through `engine.env`, apart
 *   from the engine's own model key, which AWF keeps from the agent. AWF lets
 *   the first process that reads a token keep it and clears it for every
 *   process that one starts, so a token there reaches Claude Code and never
 *   the commands it runs. The brainstorm role passed `GH_TOKEN` that way, and
 *   every conversation stopped after its first question.
 */

/** Where every role stages the trusted runner for its agent, and the path its prompt uses. */
export const AGENT_BSF = "/tmp/gh-aw/agent/bsf/bin/bsf";

/** The pre-agent line that stages the trusted runner at {@link AGENT_BSF}. */
export const STAGE_LINE = 'cp -R "$RUNNER_TEMP/bsf/." /tmp/gh-aw/agent/bsf/bin/';

/** `bsf` subcommands that call GitHub, and so need the conversation service inside the container. */
const NETWORK_SUBCOMMANDS = new Set(["brainstorm"]);

/** Where the conversation service listens, as the agent sees it. */
export const TALK_SOCKET = "/tmp/gh-aw/agent/bsf/talk.sock";

/** The step line that starts the conversation service at {@link TALK_SOCKET}. */
export const TALK_START = `bsf talk start --socket ${TALK_SOCKET}`;

/** The one credential `engine.env` may carry: the engine's own key, which AWF excludes from the agent and proxies. */
const ENGINE_OWN_CREDENTIALS = new Set(["ANTHROPIC_API_KEY"]);

/** A value that is a secret or a minted token. */
const SECRET_VALUE = /\$\{\{\s*(secrets\.|steps\.[\w-]+\.outputs\.token)/;

/** A name that says it holds a credential. */
const SECRET_NAME = /(^|_)(TOKEN|SECRET|PASSWORD|PAT)$|_KEY$/;

/** `engine.env` entries that would hand a credential to the agent's container. */
export function credentialGaps(frontmatter: string): readonly string[] {
  let env: Record<string, unknown> = {};
  try {
    const doc = parseYaml(frontmatter) as { engine?: { env?: Record<string, unknown> } } | null;
    env = doc?.engine?.env ?? {};
  } catch {
    return [];
  }
  const gaps: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (ENGINE_OWN_CREDENTIALS.has(k)) continue;
    const value = typeof v === "string" ? v : "";
    if (SECRET_VALUE.test(value) || (SECRET_NAME.test(k) && value !== "")) {
      gaps.push(
        `engine.env passes ${k} into the agent's container. AWF clears a token after its first read, so it never reaches ` +
          "the commands the agent runs, and a credential should not be in the agent's reach: hold it on the runner and serve " +
          "the agent through a service, as `bsf talk` does",
      );
    }
  }
  return gaps;
}

/** Variables a shell has without anyone passing them. */
const SHELL_VARS = new Set(["HOME", "PATH", "PWD", "TMPDIR", "USER"]);

/** A template split at its frontmatter. */
export function splitTemplate(text: string): { readonly frontmatter: string; readonly body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  return m === null ? { frontmatter: "", body: text } : { frontmatter: m[1] ?? "", body: m[2] ?? "" };
}

/** One command the prompt gives its agent: where it calls `bsf` from, the subcommand, and what it expands. */
export interface AgentCommand {
  readonly text: string;
  readonly bsf: string;
  readonly subcommand: string;
  readonly variables: readonly string[];
}

const BSF_CALL = /(^|[\s`(;&|])((?:[\w./-]*\/)?bsf)\s+([a-z][\w-]*)/;

/**
 * The commands in a prompt that run `bsf`: every line of a fenced code block,
 * and every inline code span with an argument (a flag or a quoted value), so
 * a name in a sentence ("`bsf setup submit` answers…") is not mistaken for one.
 */
export function agentCommands(body: string): readonly AgentCommand[] {
  const lines: string[] = [];
  const fences = body.split(/^```[^\n]*\n/m);
  // Odd pieces are inside a fence.
  fences.forEach((piece, i) => {
    if (i % 2 === 1) {
      const inner = piece.split(/^```/m)[0] ?? "";
      lines.push(...inner.split("\n"));
    }
  });
  const prose = body.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  // An indented code block, as in a numbered list's step.
  for (const line of prose.split("\n")) if (/^\s{3,}(?:[\w./-]*\/)?bsf\s+[a-z]/.test(line)) lines.push(line);
  for (const span of prose.matchAll(/`([^`\n]+)`/g)) {
    const t = span[1] ?? "";
    if (/\s--?[a-z]|"\$|\s\$/.test(t)) lines.push(t);
  }
  const out: AgentCommand[] = [];
  for (const line of lines) {
    const m = BSF_CALL.exec(line);
    if (m === null) continue;
    const variables = [...line.matchAll(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g)].map((v) => v[1] ?? "").filter((v) => !SHELL_VARS.has(v));
    out.push({ text: line.trim(), bsf: m[2] ?? "bsf", subcommand: m[3] ?? "", variables: [...new Set(variables)] });
  }
  return out;
}

/** The keys of `engine.env` in a template's frontmatter. */
export function engineEnv(frontmatter: string): ReadonlySet<string> {
  try {
    const doc = parseYaml(frontmatter) as { engine?: { env?: Record<string, unknown> } } | null;
    return new Set(Object.keys(doc?.engine?.env ?? {}));
  } catch {
    return new Set();
  }
}

/**
 * Everything a role's prompt asks of its container that the container does not provide.
 *
 * @param template - the role's markdown source
 * @param lock - its compiled lock file, when there is one
 * @returns one sentence per gap; empty when the prompt and the runtime agree
 */
/**
 * What a role's job can give its agent, each of which costs time on every run.
 *
 *   browser     the Playwright tool or `bsf browser serve` (a browser install)
 *   app         `bsf sandbox start` (install, build, services, the app itself)
 *   encoder     `bsf media ensure-ffmpeg`
 *   github_mcp  the GitHub MCP server gh-aw adds unless `github: false`
 */
export const CAPABILITIES = ["browser", "app", "encoder", "github_mcp"] as const;
export type Capability = (typeof CAPABILITIES)[number];

const NEEDS_LINE = /^# bsf-needs:\s*([^\n]*)$/m;

/** What the frontmatter provides. */
export function providedCapabilities(frontmatter: string): ReadonlySet<Capability> {
  const out = new Set<Capability>();
  if (/^ {2}playwright:/m.test(frontmatter) || /run: bsf browser serve/.test(frontmatter)) out.add("browser");
  if (/run: bsf sandbox start/.test(frontmatter)) out.add("app");
  if (/run: bsf media ensure-ffmpeg/.test(frontmatter)) out.add("encoder");
  if (!/^ {2}github:\s*false\s*$/m.test(frontmatter)) out.add("github_mcp");
  return out;
}

/** What the prompt itself shows it uses. */
function promptCapabilities(body: string): ReadonlySet<Capability> {
  const out = new Set<Capability>();
  if (/playwright-cli|"before" screenshot/.test(body)) out.add("browser");
  if (/mcp__github|GitHub MCP tool/.test(body)) out.add("github_mcp");
  return out;
}

/**
 * A role gets exactly what it declares, and declares what its prompt uses.
 *
 * Triage once installed browsers and started the app for every request, bugs
 * or not: ten minutes on a README typo before 19 seconds of model work. The
 * cloud setup agent installed a browser its prompt says not to use, and the
 * hardener's prompt asked for a video it had no recorder for. Each was a
 * capability nobody had decided on. Here each one is a decision written in
 * the template (`# bsf-needs: browser, app`), and anything provided without
 * it, declared without being provided, or used by the prompt without either,
 * fails the template.
 */
export function capabilityGaps(template: string): readonly string[] {
  const { frontmatter, body } = splitTemplate(template);
  const m = NEEDS_LINE.exec(frontmatter);
  if (m === null) return ["the frontmatter has no `# bsf-needs:` line saying what this role needs (none, or some of: " + CAPABILITIES.join(", ") + ")"];
  const words = (m[1] ?? "").split(",").map((w) => w.trim()).filter((w) => w !== "" && w !== "none");
  const gaps: string[] = [];
  const declared = new Set<Capability>();
  for (const w of words) {
    if ((CAPABILITIES as readonly string[]).includes(w)) declared.add(w as Capability);
    else gaps.push(`bsf-needs names "${w}", which is not a capability (${CAPABILITIES.join(", ")})`);
  }
  const provided = providedCapabilities(frontmatter);
  const used = promptCapabilities(body);
  for (const c of CAPABILITIES) {
    if (provided.has(c) && !declared.has(c)) gaps.push(`provides ${c}, which bsf-needs does not declare: every run pays for it`);
    if (declared.has(c) && !provided.has(c)) gaps.push(`declares ${c}, which the frontmatter does not provide`);
    if (used.has(c) && !declared.has(c)) gaps.push(`the prompt uses ${c}, which the role does not have`);
  }
  if (declared.has("browser") && !used.has("browser")) gaps.push("declares a browser that no line of the prompt uses");
  return gaps;
}

export function runtimeGaps(template: string, lock?: string): readonly string[] {
  const { frontmatter, body } = splitTemplate(template);
  const commands = agentCommands(body);
  const credentials = [...credentialGaps(frontmatter), ...capabilityGaps(template)];
  if (commands.length === 0) return credentials;
  const gaps: string[] = [...credentials];
  const env = engineEnv(frontmatter);
  // The agent's own step in the lock: a variable other steps set is not one
  // the agent's shell has.
  const agentStep = lock === undefined ? undefined : agentStepOf(lock);
  if (lock !== undefined && agentStep === null) gaps.push("the compiled lock has no step that runs the agent");
  for (const c of commands) {
    if (c.bsf !== AGENT_BSF) {
      gaps.push(`the prompt runs \`${c.bsf} ${c.subcommand}\`, which the agent's container cannot run; use ${AGENT_BSF}: ${c.text}`);
    }
    for (const v of c.variables) {
      if (!env.has(v)) gaps.push(`the prompt expands $${v}, which engine.env does not pass: ${c.text}`);
      else if (typeof agentStep === "string" && !new RegExp(`^\\s+${v}:`, "m").test(agentStep)) gaps.push(`$${v} is in engine.env but not in the compiled agent step; recompile`);
    }
    if (NETWORK_SUBCOMMANDS.has(c.subcommand)) {
      if (!env.has("BSF_TALK_SOCKET")) {
        gaps.push(`\`bsf ${c.subcommand}\` talks to GitHub from inside the container, and engine.env does not pass BSF_TALK_SOCKET (${TALK_SOCKET})`);
      }
      if (!frontmatter.includes(TALK_START)) {
        gaps.push(`\`bsf ${c.subcommand}\` talks to GitHub from inside the container, and no pre-agent step starts the conversation service (${TALK_START})`);
      }
    }
  }
  if (!frontmatter.includes(STAGE_LINE)) gaps.push(`the prompt runs bsf, and no pre-agent step stages it at ${AGENT_BSF} (${STAGE_LINE})`);
  return [...new Set(gaps)];
}

/** The text of the lock's step that runs the agent, from its name to the next step; null when there is none. */
export function agentStepOf(lock: string): string | null {
  const start = lock.search(/^\s+- name: Execute [^\n]*CLI\s*$/m);
  if (start < 0) return null;
  const rest = lock.slice(start + 1);
  const next = rest.search(/^\s{6}- (?:name|env|if|uses|id|run|continue-on-error):/m);
  return next < 0 ? rest : rest.slice(0, next);
}
