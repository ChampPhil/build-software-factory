/**
 * Which files are the UI. Setup records this in the sandbox manifest, and the
 * PR report asks it whether a change needs a video, so that a server-only
 * change is never refused for "touching the UI" on the spec agent's say-so.
 * What counts as a UI comes from setup's surface discovery (surfaces.ts), not
 * from a list of JavaScript frameworks.
 */
import { VISIBLE_KINDS, discoverSurfaces } from "./surfaces.js";

/** A glob (`**`, `*`) as a regular expression. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(path));
}

/**
 * The files of every surface a person looks at (web page, mobile screen,
 * desktop window, terminal session, generated document). An API-only repo or
 * an empty discovery means no UI.
 */
export function detectUiPaths(root: string): string[] {
  const out = new Set<string>();
  for (const s of discoverSurfaces(root)) {
    if (VISIBLE_KINDS.includes(s.kind)) for (const p of s.paths) out.add(p);
  }
  return [...out].sort();
}
