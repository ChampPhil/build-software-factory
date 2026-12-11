import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { detectFrozen, frozenProblem } from "./artifact-honesty.js";
import type { Look } from "./evidence-manifest.js";
import { codeHash, encodePng, newCode, pngToRgb, sha256File, type Rgb } from "./look.js";
import { buildVideoSheet, evenTimes, tileCountFor, type Crop } from "./sheet.js";

/**
 * Screen recordings for a PR: finding what a role recorded, and making it fit.
 *
 * A role records a browser session with `playwright-cli video-start`. What it
 * leaves behind is a `.webm` of whatever length and size the session came to,
 * which is no use on a PR as it stands: GitHub will not play a video that is
 * only in a repository, and a ten-minute recording is not something a person
 * watches. So each recording becomes two files:
 *
 *   - the video, re-encoded to fit the size and length limits, which the
 *     dashboard plays and the PR links to;
 *   - a short animated GIF of it, which the PR shows inline. A recording longer
 *     than the GIF allows is sped up rather than cut, so the preview still
 *     shows the whole session.
 *
 * Everything here is deterministic and runs after the role has exited, on the
 * runner, so the model does not choose whether a recording is trimmed, and a
 * runaway session cannot fill the data ref.
 */

export const VIDEO_EXT: ReadonlySet<string> = new Set([".webm", ".mp4", ".mov"]);

export interface RecordingLimits {
  /** The longest a stored recording runs; the rest is cut. */
  readonly clipSeconds: number;
  /** The most one stored recording may weigh. Under the 10 MB a proof file may be. */
  readonly clipBytes: number;
  /** The most every recording on one PR may weigh together. */
  readonly totalBytes: number;
  /** The most the inline GIF may weigh. */
  readonly previewBytes: number;
  /** How long the GIF plays. Longer recordings are sped up to fit. */
  readonly previewSeconds: number;
}

export const RECORDING_LIMITS: RecordingLimits = {
  clipSeconds: 180,
  clipBytes: 8 * 1024 * 1024,
  totalBytes: 24 * 1024 * 1024,
  previewBytes: 4 * 1024 * 1024,
  previewSeconds: 20,
};

/** Output names carry this, so a second pass never mistakes them for new recordings. */
const STORED = ".pr";

export interface RecordedVideo {
  /** The file the role wrote, relative to the report directory. */
  readonly source: string;
  /** What the PR links to and the dashboard plays, relative to the report directory. */
  readonly file: string;
  /** The animated GIF (or a still, when a GIF would not fit) shown inline; null when none could be made. */
  readonly poster: string | null;
  readonly seconds: number | null;
  readonly bytes: number;
  /** A contact sheet of the whole recording with a stamped code, relative to the report directory; absent when none could be made. */
  readonly sheet?: string;
  /** Receipts for the recording's hashes (the original and the stored copy), only when the sheet covers its full length. */
  readonly looks?: readonly Look[];
}

export interface ProcessedRecordings {
  readonly items: readonly RecordedVideo[];
  /**
   * The report claims something that is not there: a recording that produced
   * no frames, or a file named and never written. These fail the PR check.
   */
  readonly problems: readonly string[];
  /**
   * Proof that is present and diminished: a recording with no inline preview,
   * or one left out because it would not fit. These are said on the PR and
   * never fail it.
   *
   * The two were one list, and any entry in it failed the check. So a PR with
   * a working video of the feature was rejected with "the PR does not show its
   * proof" because ffmpeg was absent from the runner and the file could not be
   * shrunk — the proof was there and better than most, and the factory blocked
   * it over its own plumbing.
   */
  readonly degraded: readonly string[];
  /** Recordings that are one still frame: never evidence. */
  readonly weak: readonly { readonly file: string; readonly why: string }[];
}

/**
 * The hard limit on any one stored proof file, recordings included.
 *
 * `clipBytes` is the target an encode aims for; this is the point past which a
 * file cannot be stored at all. They were two numbers in two files, 8 MB and
 * 10 MB, and a 9 MB recording was dropped by the first and then separately
 * complained about by the second.
 */
export const FILE_CAP_BYTES = 10 * 1024 * 1024;

/* -------------------------------------------------------------------- tools */

interface Ran {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(cmd: string, args: readonly string[]): Ran {
  const r = spawnSync(cmd, [...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 300_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Like run, but the output is bytes: a decoded frame is not text. */
function runBytes(cmd: string, args: readonly string[]): Buffer | null {
  const r = spawnSync(cmd, [...args], { maxBuffer: 256 * 1024 * 1024, timeout: 120_000 });
  return r.status === 0 && Buffer.isBuffer(r.stdout) ? r.stdout : null;
}

/** One frame of a video as RGB, optionally cut to a crop; null when ffmpeg cannot give it. */
export function grabFrame(file: string, seconds: number, crop?: Crop | { readonly w: number; readonly h: number; readonly x: number; readonly y: number }): Rgb | null {
  const vf = crop === undefined ? [] : ["-vf", `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`];
  const out = runBytes("ffmpeg", ["-v", "error", "-ss", seconds.toFixed(2), "-i", file, ...vf, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "image2pipe", "-c:v", "png", "-"]);
  return out === null || out.length === 0 ? null : pngToRgb(out);
}

export function hasTool(cmd: "ffmpeg" | "ffprobe"): boolean {
  return run(cmd, ["-version"]).status === 0;
}

export interface Probe {
  readonly seconds: number | null;
  readonly width: number | null;
  readonly height: number | null;
}

/** What a video is, or null when it is not one. A webm cut short can have no duration; that is not unreadable. */
export function probe(file: string): Probe | null {
  const r = run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  if (r.status !== 0) return null;
  try {
    const j = JSON.parse(r.stdout) as {
      format?: { duration?: string };
      streams?: { codec_type?: string; width?: number; height?: number }[];
    };
    const video = (j.streams ?? []).find((s) => s.codec_type === "video");
    if (video === undefined) return null;
    const d = Number(j.format?.duration);
    return {
      seconds: Number.isFinite(d) && d > 0 ? d : null,
      width: video.width ?? null,
      height: video.height ?? null,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ finding */

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile()) yield full;
  }
}

/** Every recording under a directory, as paths relative to it, skipping what this module already made. */
export function findRecordings(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const abs of walk(dir)) {
    const name = basename(abs);
    if (!VIDEO_EXT.has(extname(name).toLowerCase())) continue;
    if (name.includes(`${STORED}.`)) continue;
    out.push(relative(dir, abs));
  }
  return out.sort();
}

/* ------------------------------------------------------------------ padding */

/**
 * The tool that records a browser fixes the video's size when recording starts.
 * A page drawn smaller than that (a phone-size window on a desktop-size video)
 * sits in the top-left corner and the rest is filled with this grey. A person
 * watching sees a small picture in a big grey frame, however the role sized its
 * window, so the grey is cut off before the recording is stored.
 */
export const PAD_GREY = 128;
const PAD_TOLERANCE = 8;
/** A recording is only cut when the page is clearly less than the frame. */
const PAD_MIN_SAVING = 0.08;
const PAD_MIN_SIDE = 64;

export interface Box {
  readonly width: number;
  readonly height: number;
}

/**
 * The part of the frame that is the page, from decoded frames (rgb24). A column
 * or row that is padding grey in every frame is not the page. The result is the
 * whole frame when there is no padding worth cutting. Sizes are even, which
 * the video encoder needs.
 */
export function contentBox(frames: readonly Buffer[], width: number, height: number): Box {
  const whole: Box = { width, height };
  if (width < PAD_MIN_SIDE || height < PAD_MIN_SIDE || frames.length === 0) return whole;
  let right = -1;
  let bottom = -1;
  const grey = (f: Buffer, i: number): boolean =>
    Math.abs(f[i]! - PAD_GREY) <= PAD_TOLERANCE && Math.abs(f[i + 1]! - PAD_GREY) <= PAD_TOLERANCE && Math.abs(f[i + 2]! - PAD_GREY) <= PAD_TOLERANCE;
  for (const f of frames) {
    if (f.length < width * height * 3) return whole;
    for (let y = 0; y < height; y++) {
      // The last column in this row that is not padding.
      for (let x = width - 1; x >= 0; x--) {
        if (grey(f, (y * width + x) * 3)) continue;
        if (x > right) right = x;
        if (y > bottom) bottom = y;
        break;
      }
    }
  }
  if (right < 0 || bottom < 0) return whole;
  const even = (n: number, max: number): number => Math.min(max, n % 2 === 0 ? n : n + 1);
  const box = { width: even(right + 1, width), height: even(bottom + 1, height) };
  if (box.width < PAD_MIN_SIDE || box.height < PAD_MIN_SIDE) return whole;
  return 1 - (box.width * box.height) / (width * height) >= PAD_MIN_SAVING ? box : whole;
}

/** The page's box within a recording, found by decoding a few frames; null when the recording has no padding or cannot be read. */
export function paddingBox(file: string, width: number, height: number): Box | null {
  const out = runBytes("ffmpeg", ["-v", "error", "-i", file, "-vf", "fps=2", "-frames:v", "6", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  if (out === null || out.length < width * height * 3) return null;
  const size = width * height * 3;
  const frames: Buffer[] = [];
  for (let at = 0; at + size <= out.length; at += size) frames.push(out.subarray(at, at + size));
  const box = contentBox(frames, width, height);
  return box.width === width && box.height === height ? null : box;
}

const cropFilter = (box: Box | null): string => (box === null ? "" : `crop=${box.width}:${box.height}:0:0,`);

/* ----------------------------------------------------------------- encoding */

/** Strongest last: each step is smaller and softer than the one before it. */
const VIDEO_LADDER: readonly { readonly width: number; readonly crf: number }[] = [
  { width: 960, crf: 30 },
  { width: 720, crf: 34 },
  { width: 540, crf: 38 },
  { width: 420, crf: 42 },
];

const GIF_LADDER: readonly { readonly fps: number; readonly width: number }[] = [
  { fps: 8, width: 480 },
  { fps: 6, width: 400 },
  { fps: 5, width: 320 },
  { fps: 4, width: 260 },
];

/** H.264 in an mp4 plays everywhere, and a screen recording compresses to very little. */
function encodeVideo(src: string, out: string, lim: RecordingLimits, box: Box | null): number | null {
  for (const { width, crf } of VIDEO_LADDER) {
    const r = run("ffmpeg", [
      "-y", "-v", "error", "-i", src,
      "-t", String(lim.clipSeconds), "-an",
      "-vf", `${cropFilter(box)}fps=15,scale='min(${width},iw)':-2`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf),
      "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      out,
    ]);
    if (r.status !== 0) return null;
    const size = statSync(out).size;
    if (size <= lim.clipBytes) return size;
  }
  return null;
}

function encodeGif(src: string, out: string, seconds: number | null, lim: RecordingLimits, box: Box | null): number | null {
  // Speed a long recording up to the preview's length rather than cutting it:
  // the point of the preview is to show the whole session.
  const factor = seconds !== null && seconds > lim.previewSeconds ? lim.previewSeconds / seconds : 1;
  const speed = factor < 1 ? `setpts=${factor.toFixed(5)}*(PTS-STARTPTS),` : "";
  for (const { fps, width } of GIF_LADDER) {
    const vf = `${cropFilter(box)}${speed}fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`;
    const r = run("ffmpeg", ["-y", "-v", "error", "-i", src, "-t", String(lim.previewSeconds + 1), "-an", "-vf", vf, "-loop", "0", out]);
    if (r.status !== 0 || !existsSync(out)) return null;
    const size = statSync(out).size;
    if (size <= lim.previewBytes) return size;
  }
  return null;
}

/** A single frame, for when even the smallest GIF would be too heavy. */
function encodeStill(src: string, out: string, seconds: number | null, box: Box | null): boolean {
  const at = seconds === null ? 0 : Math.min(1, seconds / 2);
  const r = run("ffmpeg", ["-y", "-v", "error", "-ss", at.toFixed(2), "-i", src, ...(box === null ? [] : ["-vf", cropFilter(box).replace(/,$/, "")]), "-frames:v", "1", out]);
  return r.status === 0 && existsSync(out);
}

/**
 * A contact sheet of the whole recording, with a stamped code, written to `out`.
 * Frames come from across its full length; the receipt is only given when the
 * first and the last third both appear. Null when no frame could be read.
 */
function recordingSheet(src: string, stored: string, seconds: number, box: Box | null, out: string): { readonly looks: readonly Look[] } | null {
  const code = newCode();
  const crop = box === null ? undefined : { w: box.width, h: box.height, x: 0, y: 0 };
  const s = buildVideoSheet(basename(src), seconds, evenTimes(seconds, tileCountFor(seconds)), (t) => grabFrame(src, t, crop), { foldSame: true, code });
  if (s === null) return null;
  writeFileSync(out, encodePng(s.sheet));
  if (!s.covers) return { looks: [] };
  const now = new Date().toISOString();
  const hashes = [...new Set([sha256File(src), sha256File(stored)])];
  return { looks: hashes.map((sha256) => ({ sha256, code_hash: codeHash(sha256, code), looked_at: now, sheet: basename(out) })) };
}

/* ---------------------------------------------------------------- the whole */

export interface ProcessOptions {
  readonly limits?: Partial<RecordingLimits>;
  /** Where originals go once a smaller copy exists. Default: `raw-recordings` beside the directory. */
  readonly rawDir?: string;
}

const slugOf = (rel: string): string =>
  rel
    .slice(0, rel.length - extname(rel).length)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "recording";

/**
 * Make every recording under `dir` fit a PR. Each becomes `recordings/<name>.pr.mp4`
 * and `recordings/<name>.pr.gif`; the original is moved out of `dir`, so the data
 * ref keeps the small copy and the workflow's artifact keeps the original.
 */
export function processRecordings(dir: string, opts: ProcessOptions = {}): ProcessedRecordings {
  const lim: RecordingLimits = { ...RECORDING_LIMITS, ...opts.limits };
  const sources = findRecordings(dir);
  if (sources.length === 0) return { items: [], problems: [], degraded: [], weak: [] };

  const problems: string[] = [];
  const degraded: string[] = [];
  const weak: { file: string; why: string }[] = [];
  const items: RecordedVideo[] = [];
  const canEncode = hasTool("ffmpeg") && hasTool("ffprobe");
  if (!canEncode) {
    degraded.push("ffmpeg is not installed on this runner, so recordings are kept as they were written, with no preview");
  }
  const rawDir = opts.rawDir ?? join(dirname(dir), "raw-recordings");
  const outDir = join(dir, "recordings");
  const used = new Set<string>();
  let total = 0;

  for (const rel of sources) {
    const abs = join(dir, rel);
    const size = statSync(abs).size;
    if (size === 0) {
      // Stays a failure: the role recorded nothing and the report says it did.
      problems.push(`${rel} is empty: the recording never got any frames`);
      continue;
    }

    let slug = slugOf(rel);
    for (let n = 2; used.has(slug); n++) slug = `${slugOf(rel)}-${n}`;
    used.add(slug);

    if (!canEncode) {
      // Keep it whole up to the hard cap rather than the encode target. A 9 MB
      // recording of the feature working is proof; dropping it for being over
      // a number that only describes what an encode aims for threw away the
      // most valuable thing on the PR.
      if (size > FILE_CAP_BYTES) {
        degraded.push(
          `${rel} is ${mb(size)} and could not be stored: over the ${mb(FILE_CAP_BYTES)} a proof file may be, ` +
            `and ffmpeg is not on this runner to shrink it`,
        );
        continue;
      }
      if (size > lim.clipBytes) {
        degraded.push(`${rel} is ${mb(size)}, over the ${mb(lim.clipBytes)} an encode aims for, and is stored as it was written`);
      }
      if (total + size > lim.totalBytes) {
        degraded.push(`${rel} was left out: the recordings on one PR may weigh ${mb(lim.totalBytes)} together`);
        continue;
      }
      total += size;
      items.push({ source: rel, file: rel, poster: null, seconds: null, bytes: size });
      continue;
    }

    const info = probe(abs);
    if (info === null) {
      degraded.push(`${rel} could not be read as a video`);
      continue;
    }

    // Honesty before shrinking: a recording that is one still frame is a bad
    // artifact however small it encodes. Judged on the original, with its real length.
    if (info.seconds !== null) {
      const frozen = detectFrozen(abs, info.seconds);
      const why = frozen === null ? null : frozenProblem(rel, frozen);
      if (why !== null) {
        degraded.push(why);
        weak.push({ file: rel, why });
      }
    }

    // The grey the recorder pads a small page with is cut off first: the stored copy shows the page.
    const box = info.width !== null && info.height !== null ? paddingBox(abs, info.width, info.height) : null;

    mkdirSync(outDir, { recursive: true });
    const mp4 = join(outDir, `${slug}${STORED}.mp4`);
    const bytes = encodeVideo(abs, mp4, lim, box);
    if (bytes === null) {
      degraded.push(`${rel} stays over ${mb(lim.clipBytes)} even at the lowest quality, so it was left out`);
      continue;
    }
    if (total + bytes > lim.totalBytes) {
      degraded.push(`${rel} was left out: the recordings on one PR may weigh ${mb(lim.totalBytes)} together`);
      continue;
    }
    total += bytes;

    let poster: string | null = null;
    const gif = join(outDir, `${slug}${STORED}.gif`);
    if (encodeGif(abs, gif, info.seconds, lim, box) !== null) {
      poster = relative(dir, gif);
    } else {
      const still = join(outDir, `${slug}${STORED}.png`);
      if (encodeStill(abs, still, info.seconds, box)) poster = relative(dir, still);
      else degraded.push(`${rel} has no preview: the GIF and the still both failed`);
    }

    // A contact sheet across the whole length, so a judge can look at it in one go. Never a reason to fail.
    let sheet: string | undefined;
    let looks: readonly Look[] | undefined;
    if (info.seconds !== null) {
      try {
        const sheetPath = join(outDir, `${slug}${STORED}.sheet.png`);
        const made = recordingSheet(abs, mp4, info.seconds, box, sheetPath);
        if (made !== null) {
          const rel = relative(dir, sheetPath);
          sheet = rel;
          looks = made.looks.map((l) => ({ ...l, sheet: rel }));
        }
      } catch {
        // no sheet; the recording stands without one
      }
    }

    mkdirSync(rawDir, { recursive: true });
    renameSync(abs, join(rawDir, `${slug}${extname(rel).toLowerCase()}`));
    items.push({
      source: rel,
      file: relative(dir, mp4),
      poster,
      seconds: info.seconds === null ? null : Math.min(info.seconds, lim.clipSeconds),
      bytes,
      ...(sheet === undefined ? {} : { sheet, looks: looks ?? [] }),
    });
  }
  return { items, problems, degraded, weak };
}

/* ---------------------------------------------------------------- formatting */

export const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
