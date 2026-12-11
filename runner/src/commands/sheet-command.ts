/**
 * `bsf sheet`: many frames, or many pictures, on one image with a code stamped
 * in a bar below it. Reading the code is how a role shows it looked at the
 * sheet (`bsf evidence add --seen CODE`). A sheet of a recording only counts as
 * a look when it has frames from across the whole length.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { evidenceDirOf, findFile } from "./look-command.js";
import { CODE_LENGTH, encodePng, newCode, readImage, recordLooks, sha256File, type Rgb } from "../lib/look.js";
import { grabFrame, hasTool, probe, VIDEO_EXT } from "../lib/recordings.js";
import { MAX_TILES, buildVideoSheet, evenTimes, layoutSheet, parseCrop, parseGrid, parseSeconds, parseTimes, tileCountFor } from "../lib/sheet.js";

export const SHEET_USAGE = [
  "usage: bsf sheet VIDEO [--at 3s,9s,20s | --every 2s | --grid 4x3] [--crop WxH+X+Y] [--out PATH]",
  "       bsf sheet IMG1 IMG2 ... [--label a,b,c] [--out PATH]",
  "  A video becomes one picture of frames across its whole length, with the time on each. With no option it takes 8 or more, evenly.",
  "  Pictures are lined up side by side (the same page at several sizes, or two pages together).",
  "  Add --dir REPORT_DIR or --role to say where your evidence record is. Open the sheet, read the code in the black bar, and pass it as --seen.",
].join("\n");

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function fail(message: string): number {
  process.stderr.write(`bsf sheet: ${message}\n`);
  return 2;
}

export function sheetCommand(files: readonly string[], args: Record<string, unknown>): number {
  const named = files.length > 0 ? [...files] : str(args["file"]) === undefined ? [] : [str(args["file"])!];
  if (named.length === 0) {
    process.stderr.write(`${SHEET_USAGE}\n`);
    return 2;
  }
  const dir = evidenceDirOf(args);
  const abs: string[] = [];
  for (const f of named) {
    const p = findFile(dir, f);
    if (p === null) return fail(`${f} does not exist.`);
    abs.push(p);
  }
  const isVideo = VIDEO_EXT.has(extname(abs[0]!).toLowerCase());
  const code = newCode();
  const now = new Date().toISOString();
  const outName = `${basename(abs[0]!, extname(abs[0]!))}.sheet.png`;
  const out = resolve(str(args["out"]) ?? join(dir, "looks", outName));
  const lines: string[] = [];
  let sheet: Rgb;
  let counts = true;

  if (isVideo) {
    if (abs.length > 1) return fail("give one video, or several pictures, not both kinds.");
    if (!hasTool("ffmpeg") || !hasTool("ffprobe")) return fail("ffmpeg is not installed on this machine, so a video cannot be turned into a sheet.");
    const info = probe(abs[0]!);
    if (info === null || info.seconds === null) return fail(`${named[0]} could not be read as a video with a length.`);
    const seconds = info.seconds;
    let times: number[];
    let foldSame = true;
    let cols: number | undefined;
    const at = str(args["at"]);
    const every = str(args["every"]);
    const grid = str(args["grid"]);
    if (at !== undefined) {
      const t = parseTimes(at);
      if (t === null) return fail(`--at wants times like 3s,9s,20s, not "${at}".`);
      times = t;
      foldSame = false;
    } else if (every !== undefined) {
      const step = parseSeconds(every);
      if (step === null || step <= 0) return fail(`--every wants a step like 2s, not "${every}".`);
      times = [];
      for (let t = 0; t < seconds && times.length <= MAX_TILES; t += step) times.push(t);
      if (times.length > MAX_TILES) return fail(`--every ${every} would take more than ${MAX_TILES} frames. Use a longer step.`);
      foldSame = false;
    } else if (grid !== undefined) {
      const g = parseGrid(grid);
      if (g === null) return fail(`--grid wants columns and rows like 4x3, with at most ${MAX_TILES} frames.`);
      times = evenTimes(seconds, g.cols * g.rows);
      cols = g.cols;
    } else times = evenTimes(seconds, tileCountFor(seconds));
    const cropText = str(args["crop"]);
    const crop = cropText === undefined ? undefined : (parseCrop(cropText) ?? undefined);
    if (cropText !== undefined && crop === undefined) return fail(`--crop wants a box like 640x360+0+0, not "${cropText}".`);
    const made = buildVideoSheet(basename(abs[0]!), seconds, times, (t) => grabFrame(abs[0]!, t, crop), { foldSame, ...(cols === undefined ? {} : { cols }), code });
    if (made === null) return fail("no frame could be read from the video at those times.");
    sheet = made.sheet;
    lines.push(`Frames: ${made.shown} shown from ${made.sampled} taken, between ${made.times[0]!.toFixed(1)} s and ${made.times[made.times.length - 1]!.toFixed(1)} s of ${seconds.toFixed(1)} s.`);
    if (made.note !== "") lines.push(made.note);
    if (!made.covers) {
      counts = false;
      lines.push("This sheet has no frame from the first third and the last third of the recording, so it does not count as a look at the recording. Leave out --at, or add times from both ends.");
    }
  } else {
    const tiles: { img: Rgb; label: string }[] = [];
    const labels = (str(args["label"]) ?? "").split(",").map((l) => l.trim());
    for (const [i, p] of abs.entries()) {
      const img = readImage(p);
      if (img === null) return fail(`${named[i]} could not be read as a picture. PNG files always work; other types need ffmpeg.`);
      tiles.push({ img, label: labels[i] !== undefined && labels[i] !== "" ? labels[i] : basename(p, extname(p)) });
    }
    sheet = layoutSheet(tiles, Math.min(3, tiles.length), `${tiles.length} PICTURES SIDE BY SIDE`, code);
    lines.push(`Pictures: ${tiles.map((t) => `${t.label} (${t.img.width} by ${t.img.height})`).join(", ")}. Large ones are shown smaller; use bsf look on one for the exact measurements.`);
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, encodePng(sheet));
  if (counts) {
    const saved = recordLooks(dir, abs.map((p) => sha256File(p)), code, now, basename(out));
    if (!saved.ok) return fail(saved.error);
  }
  process.stdout.write(
    [
      `Sheet: ${out}`,
      `Open that sheet now and read the ${CODE_LENGTH}-character code in the black bar under it.${counts ? " Then record each file it shows with: bsf evidence add ... --seen <the code>" : ""}`,
      ...lines,
      "",
    ].join("\n"),
  );
  return 0;
}
