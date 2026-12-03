import { spawn, spawnSync, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

/**
 * Starting a program the same way on every platform.
 *
 * On Windows a `.cmd` or `.bat` launcher (npm, npx, a project's
 * `node_modules/.bin/*.cmd`, the factory's own `bsf.cmd`) can only be started
 * by `cmd.exe`. The old way was `shell: true` with an argument array, which
 * joins the arguments unquoted: an argument with a space, `&`, `^` or `"` in
 * it was split or ran as a second command, and Node 24 deprecates the form
 * (DEP0190). Here the program is found on PATH first; a real executable is
 * started directly, and a launcher goes through `cmd.exe /d /s /c` with every
 * argument quoted and its shell characters escaped, the rules cross-spawn uses.
 */

export interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
  /** Set when `cmd.exe` must receive the line exactly as built. */
  readonly verbatim: boolean;
}

const META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument as `cmd.exe` passes it on to a program that parses its line the C runtime's way. */
export function quoteForCmd(arg: string, doubleEscape: boolean): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  a = `"${a}"`.replace(META, "^$1");
  // A batch launcher hands its arguments on with %*, which cmd.exe parses a
  // second time, so each escape must survive two parses.
  return doubleEscape ? a.replace(META, "^$1") : a;
}

/** Where a bare command name resolves on PATH, Windows-style, or null. */
export function resolveOnPath(cmd: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string | null {
  const exts = (env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "");
  const { delimiter } = win32;
  const extname = (p: string): string => win32.extname(p);
  const isAbsolute = (p: string): boolean => win32.isAbsolute(p);
  const join = (...p: string[]): string => win32.join(...p);
  const withExt = extname(cmd) !== "" ? [cmd] : exts.map((e) => `${cmd}${e.toLowerCase()}`);
  if (isAbsolute(cmd) || cmd.includes("/") || cmd.includes("\\")) {
    return withExt.find(exists) ?? (exists(cmd) ? cmd : null);
  }
  const dirs = (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter((d) => d !== "");
  for (const d of dirs) {
    for (const name of withExt) {
      const p = join(d, name);
      if (exists(p)) return p;
    }
  }
  return null;
}

/**
 * How to start `cmd args` on `platform`. Pure, so it can be checked on any machine.
 */
export function invocation(
  cmd: string,
  args: readonly string[],
  opts: { readonly platform?: NodeJS.Platform; readonly env?: NodeJS.ProcessEnv; readonly exists?: (p: string) => boolean } = {},
): Invocation {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return { file: cmd, args, verbatim: false };
  const env = opts.env ?? process.env;
  const found = resolveOnPath(cmd, env, opts.exists) ?? cmd;
  if (/\.(exe|com)$/i.test(found)) return { file: found, args, verbatim: false };
  const batch = /\.(cmd|bat)$/i.test(found);
  const line = [found.replace(META, "^$1"), ...args.map((a) => quoteForCmd(a, batch))].join(" ");
  return { file: env["ComSpec"] ?? env["COMSPEC"] ?? "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

export function spawnSyncPortable(cmd: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
export function spawnSyncPortable(cmd: string, args: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<string | Buffer>;
export function spawnSyncPortable(cmd: string, args: readonly string[], options: SpawnSyncOptions = {}): SpawnSyncReturns<string | Buffer> {
  const inv = invocation(cmd, args, options.env === undefined ? {} : { env: options.env });
  return spawnSync(inv.file, [...inv.args], { ...options, shell: false, windowsVerbatimArguments: inv.verbatim });
}

export function spawnPortable(cmd: string, args: readonly string[], options: SpawnOptions = {}) {
  const inv = invocation(cmd, args, options.env === undefined ? {} : { env: options.env });
  return spawn(inv.file, [...inv.args], { ...options, shell: false, windowsVerbatimArguments: inv.verbatim });
}
