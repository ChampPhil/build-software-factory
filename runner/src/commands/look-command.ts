/**
 * `bsf look FILE`: make a copy of a picture with a code stamped in a bar below
 * it, and say what was measured on the picture. A role that really opens the
 * copy can read the code; `bsf evidence add --seen CODE` then accepts the
 * picture as looked at. The code is only on the copy: the role's record keeps a
 * hash of it, so nothing written down gives the code away.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { defaultEvidenceDir } from "./evidence-command.js";
import { CODE_LENGTH, encodePng, factLines, measure, newCode, readImage, recordLooks, sha256File, stampBand } from "../lib/look.js";

export const LOOK_USAGE = "usage: bsf look FILE [--role verifier|builder|hardener] [--dir REPORT_DIR] [--out PATH]\n  Makes a copy of the picture with a code in a bar under it, and prints what was measured. Open the copy, read the code, then record the picture with: bsf evidence add ... --seen CODE";

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** The role's report directory, from --dir or --role. */
export function evidenceDirOf(args: Record<string, unknown>): string {
  return resolve(str(args["dir"]) ?? defaultEvidenceDir(str(args["role"])));
}

/** A file named by the role: beside its report first, else relative to where the command runs. */
export function findFile(dir: string, file: string): string | null {
  for (const p of [resolve(dir, file), resolve(file)]) if (existsSync(p)) return p;
  return null;
}

export function lookCommand(files: readonly string[], args: Record<string, unknown>): number {
  const file = files[0] ?? str(args["file"]);
  if (file === undefined) {
    process.stderr.write(`${LOOK_USAGE}\n`);
    return 2;
  }
  const dir = evidenceDirOf(args);
  const abs = findFile(dir, file);
  if (abs === null) {
    process.stderr.write(`bsf look: ${file} does not exist. Take the picture first, then look at it.\n`);
    return 2;
  }
  const img = readImage(abs);
  if (img === null) {
    process.stderr.write(`bsf look: ${file} could not be read as a picture. PNG files always work; other types need ffmpeg on this machine.\n`);
    return 2;
  }
  const code = newCode();
  const out = resolve(str(args["out"]) ?? join(dir, "looks", `${basename(abs, extname(abs))}.look.png`));
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, encodePng(stampBand(img, code)));
  const saved = recordLooks(dir, [sha256File(abs)], code, new Date().toISOString());
  if (!saved.ok) {
    process.stderr.write(`bsf look: ${saved.error}\n`);
    return 2;
  }
  const facts = factLines(measure(img, extname(abs).toLowerCase() === ".png" ? 0 : 6));
  process.stdout.write(
    [
      `Viewing copy: ${out}`,
      `Open that copy now and read the ${CODE_LENGTH}-character code in the black bar under the picture. The bar was added below the picture and covers none of it.`,
      `Look at the whole picture, then record it with: bsf evidence add ... --file ${file} --seen <the code>`,
      "What was measured (numbers only, not a verdict on the picture):",
      ...facts.map((f) => `- ${f}`),
      "",
    ].join("\n"),
  );
  return 0;
}
