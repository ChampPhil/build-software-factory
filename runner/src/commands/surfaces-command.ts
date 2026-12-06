/**
 * `bsf surfaces discover [--write]`: read the repo, list its surfaces, and
 * with --write record them as the capture profile in the factory definition.
 * The owner confirms or edits the file; running it again refreshes it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertValid } from "../lib/schema.js";
import { captureProfile } from "../lib/surfaces.js";
import { guidanceFor } from "../lib/surface-guidance.js";

export const CAPTURE_PROFILE_PATH = ".factory/definition/capture-profile.json";

export function surfacesCommand(second: string | undefined, args: Record<string, unknown>): number {
  if (second !== "discover") {
    process.stderr.write("usage: bsf surfaces discover [--write] [--guidance] [--root DIR]\n");
    return 2;
  }
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const profile = captureProfile(root);
  assertValid("capture-profile", profile);
  if (profile.surfaces.length === 0) process.stdout.write("no visible surface found\n");
  for (const s of profile.surfaces) {
    const sizes = s.sizes === null ? "sizes not stated by the repo" : s.sizes.map((z) => `${z.width} ${z.unit}`).join(", ");
    process.stdout.write(`${s.kind}  ${s.name}  [${s.paths.join(", ")}]  start: ${s.start ?? "unknown"}  ${sizes}\n`);
    if (args["guidance"] === true) process.stdout.write(`  ${guidanceFor(s)}\n`);
  }
  if (args["write"] === true) {
    const file = join(root, CAPTURE_PROFILE_PATH);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
    process.stdout.write(`wrote ${CAPTURE_PROFILE_PATH}\n`);
  }
  return 0;
}
