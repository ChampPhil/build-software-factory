/**
 * `bsf surfaces discover [--guidance]`: HINTS about the repo's surfaces, read
 * from library names, manifests and run scripts.
 *
 * These are only where to start looking. They do not decide what the repo
 * serves: a library name says what a repo may use, not what it does. The
 * picture agent reads the code, cites evidence and proves each start command
 * (`bsf picture`); that is the factory's picture of the repo, and it is the
 * only one stored. This command no longer writes a capture profile.
 */
import { assertValid } from "../lib/schema.js";
import { captureProfile } from "../lib/surfaces.js";
import { guidanceFor } from "../lib/surface-guidance.js";

export function surfacesCommand(second: string | undefined, args: Record<string, unknown>): number {
  if (second !== "discover") {
    process.stderr.write("usage: bsf surfaces discover [--guidance] [--root DIR]\n");
    return 2;
  }
  if (args["write"] === true) {
    process.stderr.write("bsf surfaces discover --write is gone: these are hints only. The picture agent builds and stores the picture (bsf picture write).\n");
    return 2;
  }
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const profile = captureProfile(root);
  assertValid("capture-profile", profile);
  process.stdout.write("hints only, from library names and manifests; read the code before trusting any of them\n");
  if (profile.surfaces.length === 0) process.stdout.write("no hint of a visible surface\n");
  for (const s of profile.surfaces) {
    const sizes = s.sizes === null ? "sizes not stated by the repo" : s.sizes.map((z) => `${z.width} ${z.unit}`).join(", ");
    process.stdout.write(`${s.kind}  ${s.name}  [${s.paths.join(", ")}]  start: ${s.start ?? "unknown"}  ${sizes}\n`);
    if (args["guidance"] === true) process.stdout.write(`  ${guidanceFor(s)}\n`);
  }
  return 0;
}
