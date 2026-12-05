import { execFileSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { redact } from "./mine.js";

/**
 * What the conversation may look at: the repository, read only.
 *
 * The talk agent is not given a shell. These are in-process functions with
 * fixed arguments, confined to the checkout, that refuse `.git/`, secrets by
 * name and binary files, and redact everything they return. A person's words
 * reach this model, so the most a hostile request can do is make it read the
 * repository it already belongs to.
 */

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly strict: true;
  readonly input_schema: { readonly type: "object"; readonly properties: Record<string, unknown>; readonly required: string[]; readonly additionalProperties: false };
}

const tool = (name: string, description: string, properties: Record<string, unknown>): ToolDefinition => ({
  name,
  description,
  strict: true,
  input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});

const text = (description: string) => ({ type: "string", description });

export const REPO_TOOLS: readonly ToolDefinition[] = [
  tool("read_file", "Read a file from the repository. Returns numbered lines.", {
    path: text("Path from the repository root."),
    from_line: { type: "integer", description: "First line to return, from 1." },
    lines: { type: "integer", description: "How many lines, at most 400." },
  }),
  tool("search", "Search the repository's tracked files for a regular expression (case-insensitive). Returns path:line: text.", {
    pattern: text("An extended regular expression."),
    path: text("A directory or file to search within, or \"\" for the whole repository."),
  }),
  tool("list_files", "List the tracked files under a directory.", { path: text("A directory from the repository root, or \"\".") }),
  tool("git_log", "The recent commits touching a path: hash, date, subject.", { path: text("A file or directory, or \"\" for the whole repository.") }),
];

export interface ToolOutcome {
  readonly content: string;
  readonly isError: boolean;
}

const OUTPUT_LIMIT = 30_000;
const SECRET_NAMES = /(^|\/)(\.git|\.env(\.[\w-]+)?|\.npmrc|\.netrc|id_rsa[^/]*|id_ed25519[^/]*|[^/]*\.(pem|key|p12|pfx|keystore))(\/|$)/i;

/** The path inside the checkout a tool may touch, or why it may not. */
export function confine(root: string, asked: string): { readonly path: string; readonly rel: string } | { readonly why: string } {
  const base = realpathSync(root);
  const wanted = resolve(base, asked === "" ? "." : asked);
  let real = wanted;
  try {
    // A link inside the checkout can point anywhere; the target is what is read.
    real = realpathSync(wanted);
  } catch {
    /* it does not exist: the lexical check below still applies */
  }
  const rel = relative(base, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return { why: "that path is outside the repository" };
  const posix = rel.split(sep).join("/");
  if (SECRET_NAMES.test(posix) && !/\.env\.(example|sample|template)$/i.test(posix)) return { why: "that file may hold secrets, so it is not readable here" };
  return { path: real, rel: posix };
}

const clip = (s: string): string => (s.length > OUTPUT_LIMIT ? `${s.slice(0, OUTPUT_LIMIT)}\n[cut: ask for less at a time]` : s);

function isBinary(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(4096);
    const n = readSync(fd, head, 0, head.length, 0);
    return head.subarray(0, n).includes(0);
  } finally {
    closeSync(fd);
  }
}

function git(root: string, args: readonly string[]): string {
  try {
    return execFileSync("git", ["-C", root, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    // `git grep` exits 1 for "nothing matched".
    if (err.status === 1 && (err.stderr ?? "") === "") return "";
    throw new Error((err.stderr ?? "git failed").split("\n")[0]);
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const int = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback);

/** Run one repository tool. Never throws: a refusal or a failure is an answer. */
export function runRepoTool(root: string, name: string, input: Readonly<Record<string, unknown>>): ToolOutcome {
  const fail = (content: string): ToolOutcome => ({ content, isError: true });
  const done = (content: string): ToolOutcome => ({ content: clip(redact(content)) || "(nothing)", isError: false });
  const at = confine(root, str(input["path"]));
  if ("why" in at) return fail(at.why);
  try {
    switch (name) {
      case "read_file": {
        if (str(input["path"]) === "") return fail("give the path of a file");
        const stat = statSync(at.path);
        if (stat.isDirectory()) return done(readdirSync(at.path).join("\n"));
        if (stat.size > 2_000_000 || isBinary(at.path)) return fail("that file is binary or too large to read");
        const all = readFileSync(at.path, "utf8").split("\n");
        const from = Math.max(1, int(input["from_line"], 1));
        const count = Math.min(400, Math.max(1, int(input["lines"], 400)));
        const shown = all.slice(from - 1, from - 1 + count).map((l, i) => `${from + i}\t${l}`);
        const more = all.length - (from - 1 + shown.length);
        return done(`${shown.join("\n")}${more > 0 ? `\n[${more} more lines]` : ""}`);
      }
      case "search": {
        const pattern = str(input["pattern"]);
        if (pattern === "") return fail("give a pattern");
        const out = git(root, ["grep", "-n", "-I", "-i", "-E", "--max-count=20", "-e", pattern, "--", at.rel === "" ? "." : at.rel]);
        const kept = out.split("\n").filter((l) => l !== "" && !SECRET_NAMES.test(l.split(":")[0] ?? ""));
        return done(kept.slice(0, 200).map((l) => l.slice(0, 300)).join("\n"));
      }
      case "list_files": {
        const out = git(root, ["ls-files", "--", at.rel === "" ? "." : at.rel]).split("\n").filter((l) => l !== "" && !SECRET_NAMES.test(l));
        return done(`${out.slice(0, 600).join("\n")}${out.length > 600 ? `\n[${out.length - 600} more files: list a subdirectory]` : ""}`);
      }
      case "git_log":
        return done(git(root, ["log", "-n", "20", "--date=short", "--pretty=%h %ad %s", "--", at.rel === "" ? "." : at.rel]));
      default:
        return fail(`there is no tool called ${name}`);
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message.split(join(root, "")).join("") : String(e));
  }
}

/** One line saying what a tool call looks at, for the person watching. */
export function describeTool(name: string, input: Readonly<Record<string, unknown>>): string {
  const path = str(input["path"]);
  switch (name) {
    case "read_file":
      return `Reading \`${path}\``;
    case "search":
      return `Searching for \`${str(input["pattern"]).slice(0, 80)}\`${path === "" ? "" : ` in \`${path}\``}`;
    case "list_files":
      return path === "" ? "Listing the repository" : `Listing \`${path}\``;
    case "git_log":
      return path === "" ? "Reading the recent history" : `Reading the history of \`${path}\``;
    default:
      return name.replace(/_/g, " ");
  }
}
