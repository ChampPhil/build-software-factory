import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/** One `bsf` command that a workflow step runs, with the environment that step gives it. */
export interface BsfStep {
  readonly file: string;
  /** Where the step sits, so a failure points at it. */
  readonly where: string;
  readonly stepName: string;
  /** The words of the command, e.g. ["report", "store"]. */
  readonly command: readonly string[];
  /** The flags it is run with, without the dashes. */
  readonly flags: ReadonlySet<string>;
  /** The names set on the workflow, the job or the step. */
  readonly env: ReadonlySet<string>;
}

/** The front matter of a role prompt: the YAML between the first two `---` lines. */
function frontMatter(text: string): string {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, "\n"));
  return m?.[1] ?? "";
}

/** The workflow definitions the factory ships: the pipelines and the role prompts, not their compiled hosts. */
export function workflowFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => /^factory-.*\.(yml|md)$/.test(f) && !/-host\.md$/.test(f) && !/\.lock\.yml$/.test(f))
    .sort();
}

// A `bsf` that is being run: at the start of a command, not inside a sentence.
const BSF = /(?:^|[;&|({!]|\$\(|\bthen\b|\bdo\b|\belse\b|\bif\b)\s*(?:[\w$"{}.~-]*\/)?bsf\s+([^\n;&|)]*)/g;

/** The commands in one `run:` script. Comment lines are ignored and `\` continues a line. */
export function bsfCommands(script: string): { command: string[]; flags: Set<string> }[] {
  const joined = script
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n")
    .replace(/\\\n/g, " ");
  const out: { command: string[]; flags: Set<string> }[] = [];
  for (const line of joined.split("\n")) {
    BSF.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = BSF.exec(line)) !== null) {
      const tokens = (m[1] ?? "").trim().split(/\s+/).filter((t) => t !== "");
      const command: string[] = [];
      const flags = new Set<string>();
      for (const t of tokens) {
        if (t.startsWith("--")) flags.add(t.slice(2).replace(/=.*$/, ""));
        else if (flags.size === 0 && command.length < 2 && /^[a-z][a-z-]*$/.test(t)) command.push(t);
      }
      if (command.length > 0) out.push({ command, flags });
    }
  }
  return out;
}

/** Every `bsf` command in every step of every workflow and role prompt in `dir`. */
export function bsfSteps(dir: string): BsfStep[] {
  const out: BsfStep[] = [];
  for (const file of workflowFiles(dir)) {
    const raw = readFileSync(join(dir, file), "utf8");
    const doc: unknown = parse(file.endsWith(".md") ? frontMatter(raw) : raw);
    const walk = (node: unknown, env: ReadonlySet<string>, where: string): void => {
      if (Array.isArray(node)) {
        node.forEach((n, i) => walk(n, env, `${where}[${i}]`));
        return;
      }
      if (node === null || typeof node !== "object") return;
      const obj = node as Record<string, unknown>;
      const own = obj["env"] !== null && typeof obj["env"] === "object" && !Array.isArray(obj["env"]) ? Object.keys(obj["env"]) : [];
      const here = new Set([...env, ...own]);
      if (typeof obj["run"] === "string") {
        for (const c of bsfCommands(obj["run"])) {
          out.push({ file, where, stepName: typeof obj["name"] === "string" ? obj["name"] : "(unnamed step)", command: c.command, flags: c.flags, env: here });
        }
      }
      for (const [k, v] of Object.entries(obj)) if (k !== "run" && k !== "env") walk(v, here, `${where}.${k}`);
    };
    walk(doc, new Set(), file);
  }
  return out;
}
