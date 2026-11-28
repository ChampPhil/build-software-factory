/**
 * The configuration names a repository's code reads.
 *
 * Purpose:
 *     Before a factory job spends a model run, something has to list every
 *     setting the app looks up. This file does that by reading the source
 *     the same way every time. It does not start the app, and it does not
 *     read secret values. Running it again on the same files produces the
 *     same list. When the checkout is a git repository, `.gitignore` is
 *     the authority for which files are scanned. Product folders are not
 *     special-cased. Non-code extensions are never read.
 *
 * Key terms:
 *     - Configuration name: a setting the code looks up by a fixed name,
 *       such as process.env.DATABASE_URL or os.environ["CLERK_SECRET_KEY"].
 *     - Env example: a file such as .env.example. Its names are settings
 *       even when no source line reads them yet.
 *     - Built-in skip: PATH, HOME, CI, NODE_ENV, PORT, and the factory's own
 *       names. PORT is the listen port the host assigns; apps read it with
 *       a fallback, and it is not a credential. This is a starting list,
 *       not a complete one. A machine name it does not know, such as USER
 *       or TMPDIR, is left for the person to clear with "ignore this key".
 *     - Dynamic read: the code looks up a name that is computed while the
 *       program runs. The file is reported as unknown. It does not pause
 *       the factory, because a pause there would stop every repo that
 *       loads configuration in a loop.
 *     - Sign-in vendor: a library or a page that logs in on someone else's
 *       site, such as Clerk or Google. The screen shows it so the person
 *       can connect a test account or take that journey off the finish line.
 *
 * Exports:
 *     - scanConfigNames: the names, where each was found, dynamic files,
 *       and sign-in vendors.
 *     - isBuiltinSkip: whether a name is on the starting skip list.
 *     - BUILTIN_SKIP: the starting names.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { extname, join, relative } from "node:path";

/**
 * Directory names that are never application source: package installs, VCS
 * metadata, virtualenvs, compiler output, and the factory's own copy. This
 * is not a list of product folders. When the checkout is a git repo,
 * `.gitignore` decides which files are scanned; these names still skip a
 * tracked install tree and `.factory`.
 */
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "vendor", "target", ".next",
  ".factory", "coverage", "__pycache__", ".venv", "venv",
]);

const CODE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".rb", ".go", ".rs", ".java", ".php"]);

/** Names that are the machine or the factory, not an app setting. A start, not a complete list. */
export const BUILTIN_SKIP = new Set(["PATH", "HOME", "CI", "NODE_ENV", "PORT", "ANTHROPIC_API_KEY"]);

const LITERAL = [
  /process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /process\.env\[['"]([A-Za-z_][A-Za-z0-9_]*)['"]\]/g,
  /import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
  /os\.environ(?:\.get)?\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /os\.environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
  /os\.getenv\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /ENV(?:\.fetch)?\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /os\.Getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
  /System\.getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
];

const DYNAMIC = [
  /process\.env\s*\[(?!['"])/,
  /os\.environ(?:\.get)?\(\s*(?!['"])/,
  /os\.environ\[\s*(?!['"])/,
];

const EXAMPLE = /^\.env\.(example|sample|template)$/i;

/** A login that happens on someone else's site. */
export interface SignInVendor {
  /** A short name a person would recognise, such as Clerk. */
  readonly vendor: string;
  /** The file that showed the vendor. */
  readonly where: string;
}

export interface ConfigNameScan {
  /** Name to the first file:line that reads it. */
  readonly names: ReadonlyMap<string, string>;
  /** Files that read a computed name. These do not pause the factory. */
  readonly dynamic: readonly string[];
  /** Logins on someone else's site. */
  readonly signIn: readonly SignInVendor[];
  readonly filesRead: number;
}

/**
 * Whether a name is on the starting skip list.
 *
 * name: the configuration name.
 * Returns true for PATH, HOME, CI, NODE_ENV, PORT, and the factory's own names.
 */
export function isBuiltinSkip(name: string): boolean {
  if (BUILTIN_SKIP.has(name)) return true;
  return name.startsWith("GITHUB_") || name.startsWith("RUNNER_") || name.startsWith("FACTORY_") || name.startsWith("GH_AW_");
}

/**
 * Names the browser bundle reads, which have to be present when the app is built.
 *
 * name: a configuration name from the scan.
 * Returns true for the public prefixes the usual web tools inline at build time.
 */
export function isClientName(name: string): boolean {
  return name.startsWith("NEXT_PUBLIC_") || name.startsWith("VITE_") || name.startsWith("PUBLIC_") || name.startsWith("REACT_APP_");
}

const VENDORS: readonly { vendor: string; pattern: RegExp }[] = [
  { vendor: "Clerk", pattern: /@clerk\/|clerk-js|clerk\.com/ },
  { vendor: "Google", pattern: /accounts\.google\.com|google-auth|@react-oauth\/google/ },
  { vendor: "NextAuth", pattern: /next-auth|@auth\/core|@auth0\// },
];

/**
 * Walk the repo and collect configuration names.
 *
 * root: the repository root. Ignored files, non-code extensions,
 * install trees, and `.factory` are not read.
 * Returns the literal names, where each was first seen, files with a
 * computed lookup, and sign-in vendors. The order of names is the order
 * the files were visited; callers sort when they show the list.
 */
export function scanConfigNames(root: string): ConfigNameScan {
  const names = new Map<string, string>();
  const dynamic: string[] = [];
  const signIn: SignInVendor[] = [];
  const seenVendor = new Set<string>();
  let filesRead = 0;
  const noteVendor = (text: string, rel: string): void => {
    for (const v of VENDORS) {
      if (seenVendor.has(v.vendor) || !v.pattern.test(text)) continue;
      seenVendor.add(v.vendor);
      signIn.push({ vendor: v.vendor, where: rel });
    }
  };
  const pkg = join(root, "package.json");
  if (existsSync(pkg)) noteVendor(safeRead(pkg), "package.json");
  for (const p of listScanFiles(root)) {
    let info;
    try {
      info = statSync(p);
    } catch {
      continue;
    }
    if (!info.isFile() || info.size > 1_000_000) continue;
    filesRead += 1;
    const rel = relative(root, p).replace(/\\/g, "/");
    readOne(p, rel, names, dynamic, noteVendor);
  }
  dynamic.sort();
  return { names, dynamic, signIn, filesRead };
}

/**
 * True when this basename is something the scan reads: application source,
 * package.json (for sign-in vendors), or an env example.
 *
 * name: the file's basename, including the extension.
 */
function isScanFileName(name: string): boolean {
  return name === "package.json" || EXAMPLE.test(name) || CODE_EXT.has(extname(name).toLowerCase());
}

/**
 * Absolute paths of files the scan should open.
 *
 * Uses `git ls-files` when `root` is a git work tree, so `.gitignore` is
 * the filter. Falls back to a `withFileTypes` walk when git is missing,
 * so tests in a temp directory still find names.
 *
 * root: the checkout.
 */
function listScanFiles(root: string): string[] {
  const fromGit = listScanFilesFromGit(root);
  if (fromGit !== null) return fromGit;
  return listScanFilesByWalk(root);
}

/**
 * Source files git still sees: tracked files plus untracked files that are
 * not ignored. Returns absolute paths, or null when `root` has no `.git`
 * (so a temp-dir test is not scanned as part of some parent repo).
 *
 * root: the checkout.
 */
function listScanFilesFromGit(root: string): string[] | null {
  if (!existsSync(join(root, ".git"))) return null;
  try {
    execFileSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  let raw = "";
  try {
    raw = execFileSync(
      "git",
      ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }
  const files: string[] = [];
  for (const rel of raw.split("\0")) {
    if (rel === "") continue;
    const parts = rel.split(/[\\/]/);
    if (parts.some((p) => SKIP_DIRS.has(p))) continue;
    const name = parts[parts.length - 1] ?? "";
    if (!isScanFileName(name)) continue;
    files.push(join(root, rel));
  }
  return files;
}

/**
 * Fallback walk when git cannot list files. Skips only install, VCS, and
 * compiler-output directory names — never a product folder. Skips a file
 * whose extension is not source, before any extra `stat`.
 *
 * root: the checkout.
 */
function listScanFilesByWalk(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 12) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const name = ent.name;
      if (SKIP_DIRS.has(name)) continue;
      if (name.startsWith(".") && !EXAMPLE.test(name)) continue;
      const p = join(dir, name);
      if (ent.isDirectory()) {
        walk(p, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      if (!isScanFileName(name)) continue;
      files.push(p);
    }
  };
  walk(root, 0);
  return files;
}

/**
 * Read one source file for literal configuration names.
 *
 * path: absolute path of the file.
 * rel: path relative to the repo, using forward slashes.
 * names: map filled with the first place each name was seen.
 * dynamic: list filled when the file looks up a computed name.
 * noteVendor: called with the file text so a sign-in library is recorded once.
 */
function readOne(
  path: string,
  rel: string,
  names: Map<string, string>,
  dynamic: string[],
  noteVendor: (text: string, rel: string) => void,
): void {
  const text = safeRead(path);
  if (text === "") return;
  noteVendor(text, rel);
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  if (EXAMPLE.test(base)) {
    text.split(/\r?\n/).forEach((line, i) => {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (m?.[1] !== undefined && !line.trim().startsWith("#") && !names.has(m[1])) names.set(m[1], `${rel}:${i + 1}`);
    });
    return;
  }
  if (base === "package.json") return;
  if (DYNAMIC.some((r) => r.test(text))) dynamic.push(rel);
  text.split(/\r?\n/).forEach((line, i) => {
    for (const re of LITERAL) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const found = m[1];
        if (found !== undefined && !names.has(found)) names.set(found, `${rel}:${i + 1}`);
      }
    }
  });
}

/**
 * Read a file as text, or an empty string when it cannot be read.
 *
 * path: absolute path.
 * Returns the text. A missing or binary file is an empty string.
 */
function safeRead(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}
