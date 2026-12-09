import { existsSync } from "node:fs";
import { posix } from "node:path";

/**
 * The folders the agent's container can see, and so the only places a file
 * path handed to the agent can point.
 *
 * Source: gh-aw's firewall container (AWF) mounts the repo checkout
 * ($GITHUB_WORKSPACE, also at /workspace), /tmp/gh-aw read-write and
 * $RUNNER_TEMP/gh-aw read-only. The rest of the runner, including the rest of
 * $RUNNER_TEMP, is hidden on purpose: it holds the factory's own tools and the
 * app's secret values. This is the ONE list; every check reads it.
 *
 * Each entry is a folder, or the name of an environment variable (with an
 * optional sub-folder) that is read when the check runs, never at load time.
 */
export const AGENT_VISIBLE_FOLDERS: readonly { readonly env?: string; readonly sub?: string; readonly path?: string }[] = [
  { env: "GITHUB_WORKSPACE" },
  { path: "/workspace" },
  { path: "/tmp/gh-aw" },
  { env: "RUNNER_TEMP", sub: "gh-aw" },
];

/** Folders that belong to the runner itself, so a path under one is a file path even if it is not on this disk (a test machine). */
const RUNNER_ONLY_ENV = ["RUNNER_TEMP", "RUNNER_WORKSPACE", "RUNNER_TOOL_CACHE", "HOME"] as const;

type Env = Readonly<Record<string, string | undefined>>;

const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** The visible folders right now, with environment variables resolved. `extra` adds places the caller itself writes for the agent. */
export function agentVisibleRoots(env: Env = process.env, extra: readonly string[] = []): string[] {
  const roots: string[] = [];
  for (const f of AGENT_VISIBLE_FOLDERS) {
    if (f.path !== undefined) roots.push(norm(f.path));
    else if (f.env !== undefined) {
      const v = env[f.env];
      if (v !== undefined && v !== "") roots.push(norm(f.sub === undefined ? v : posix.join(norm(v), f.sub)));
    }
  }
  for (const e of extra) if (e !== "") roots.push(norm(e));
  return roots;
}

const underFolder = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/**
 * The absolute file paths a value names. A path is found at the start of the
 * value or after a space, quote, "=", "," or ";", so the path part of a web
 * address is never mistaken for one. A path counts when it is under one of the
 * runner's own folders or is a real place on this machine's disk.
 */
export function absolutePathsIn(value: string, env: Env = process.env, exists: (p: string) => boolean = existsSync): string[] {
  const found: string[] = [];
  const re = /(?:^|(?<=[\s"'=,;(\[]))((?:[A-Za-z]:[\\/]|\/)[^\s"'`,;)\]]*)/g;
  for (const m of value.matchAll(re)) {
    const raw = (m[1] ?? "").replace(/[:.]+$/, "");
    const p = norm(raw);
    if (p === "" || p === "/" || p.startsWith("//")) continue;
    if (/^[A-Za-z]:\//.test(p)) {
      found.push(raw);
      continue;
    }
    const parts = p.split("/").filter((s) => s !== "");
    const runnerOwn = RUNNER_ONLY_ENV.some((k) => {
      const v = env[k];
      return v !== undefined && v !== "" && underFolder(p, norm(v));
    });
    if (runnerOwn || exists(p) || (parts.length >= 2 && exists(`/${parts[0] ?? ""}`))) found.push(raw);
  }
  return found;
}

/**
 * Throw, in plain words, when any value names a file the agent's container
 * cannot see. The agent runs on its own filesystem: a path into the runner
 * would be missing there, and a program that reads it would fail.
 *
 * what: what is being written for the agent, for the message.
 * values: the values to look at, by name.
 * extraRoots: folders this write is itself placed in.
 */
export function assertAgentCanSee(
  what: string,
  values: Readonly<Record<string, string>>,
  extraRoots: readonly string[] = [],
  env: Env = process.env,
  exists: (p: string) => boolean = existsSync,
): void {
  const roots = agentVisibleRoots(env, extraRoots);
  const bad: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    for (const p of absolutePathsIn(value, env, exists)) {
      if (!roots.some((r) => underFolder(norm(p), r))) bad.push(`${name} points at ${p}`);
    }
  }
  if (bad.length === 0) return;
  throw new Error(
    `${what} was not written. The agent works inside its own container, which can only see the repo checkout and its own scratch folders. ` +
      `These values name a file on the runner that the agent cannot open: ${bad.join("; ")}. ` +
      `Give the agent a command that asks the runner instead, or leave the value out.`,
  );
}

/** Every string in a JSON value, by dotted name, leaving out the keys whose text is free-form output rather than a pointer. */
export function stringValues(value: unknown, skip: ReadonlySet<string>): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (v: unknown, name: string): void => {
    if (typeof v === "string") out[name] = v;
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${name}[${i}]`));
    else if (typeof v === "object" && v !== null) {
      for (const [k, x] of Object.entries(v)) if (!skip.has(k)) walk(x, name === "" ? k : `${name}.${k}`);
    }
  };
  walk(value, "");
  return out;
}
