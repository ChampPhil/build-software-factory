import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

/**
 * Is an attached artifact honest? Not how much proof there is, but whether the
 * piece that is attached shows something. A recording that is one frozen frame
 * and a screenshot of a blank page are proof-shaped and prove nothing (the
 * frozen video on PR #123 was 91% one still frame).
 *
 * Everything that judges is a pure function over text or bytes; the thin
 * runners below only fetch that input.
 */

/** A recording this frozen is mostly one still frame. */
export const FROZEN_FRACTION_LIMIT = 0.5;
/** A single freeze longer than this is dead time on the tape. */
export const FROZEN_STRETCH_LIMIT_SECONDS = 10;
/** The shortest freeze ffmpeg reports (freezedetect `d`). */
export const FREEZE_MIN_SECONDS = 2;
/** An image where one colour covers more than this share is blank. */
export const BLANK_FRACTION_LIMIT = 0.99;

/* ----------------------------------------------------------- frozen frames */

export interface FrozenStretch {
  readonly start: number;
  readonly seconds: number;
}

export interface FreezeReport {
  readonly stretches: readonly FrozenStretch[];
  readonly totalSeconds: number;
  readonly frozenSeconds: number;
  readonly frozenFraction: number;
  readonly longestSeconds: number;
}

/** The stretches in ffmpeg's `freezedetect` log (stderr of a run with `-f null`). */
export function parseFreezedetect(text: string, durationSeconds: number): FreezeReport {
  const stretches: FrozenStretch[] = [];
  let start: number | null = null;
  let duration: number | null = null;
  const close = (): void => {
    if (start !== null) stretches.push({ start, seconds: duration ?? Math.max(0, durationSeconds - start) });
    start = null;
    duration = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /lavfi\.freezedetect\.freeze_(start|duration|end):\s*(-?[\d.]+)/.exec(line);
    if (m === null) continue;
    const v = Number(m[2]);
    if (!Number.isFinite(v)) continue;
    if (m[1] === "start") {
      close();
      start = v;
    } else if (m[1] === "duration") duration = v;
    else {
      if (duration === null && start !== null) duration = Math.max(0, v - start);
      close();
    }
  }
  close(); // a freeze still running when the recording ended
  const frozenSeconds = stretches.reduce((a, s) => a + s.seconds, 0);
  const longestSeconds = stretches.reduce((a, s) => Math.max(a, s.seconds), 0);
  const frozenFraction = durationSeconds > 0 ? Math.min(1, frozenSeconds / durationSeconds) : 0;
  return { stretches, totalSeconds: durationSeconds, frozenSeconds, frozenFraction, longestSeconds };
}

/** The plain-words problem, or null when the recording is fine. */
export function frozenProblem(file: string, r: FreezeReport): string | null {
  const mostly = r.frozenFraction >= FROZEN_FRACTION_LIMIT;
  const long = r.longestSeconds > FROZEN_STRETCH_LIMIT_SECONDS;
  if (!mostly && !long) return null;
  const pct = Math.round(r.frozenFraction * 100);
  const longest = r.longestSeconds.toFixed(1);
  const lead = mostly
    ? `the recording is mostly one still frame (${pct}% frozen, longest ${longest} s)`
    : `the recording sits on one still frame for ${longest} s (${pct}% frozen overall)`;
  return `${file}: ${lead}; re-record the journey only, or trim the dead time`;
}

/** Run ffmpeg's freezedetect on a video. Null when ffmpeg could not read it. */
export function detectFrozen(file: string, durationSeconds: number): FreezeReport | null {
  const r = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-map", "0:v:0", "-vf", `freezedetect=n=-60dB:d=${FREEZE_MIN_SECONDS}`, "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 300_000 },
  );
  if (r.status !== 0) return null;
  return parseFreezedetect(`${r.stdout ?? ""}\n${r.stderr ?? ""}`, durationSeconds);
}

/* ------------------------------------------------------------ blank images */

export interface Pixels {
  readonly count: number;
  /** Share of pixels that are the most common colour. */
  readonly dominantFraction: number;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface Decoded {
  readonly colorType: number;
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly rows: readonly Buffer[];
}

/**
 * A PNG's pixels, by decoding it here. Handles 8-bit, non-interlaced
 * images (what browsers and screenshot tools write); null for anything else,
 * which is then not judged rather than guessed at.
 */
export function decodePng(buf: Buffer): Decoded | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  let interlace = 0;
  const idat: Buffer[] = [];
  for (let p = 8; p + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString("latin1", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (channels === undefined || depth !== 8 || interlace !== 0 || width === 0 || height === 0 || idat.length === 0) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const cur = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) return null;
      cur[i] = (cur[i]! + add) & 0xff;
    }
    rows.push(cur);
    prev = cur;
  }
  return { colorType, width, height, channels, rows };
}

/** How uniform a PNG is: the share of its pixels that are one colour. */
export function pngUniformity(buf: Buffer): Pixels | null {
  const png = decodePng(buf);
  if (png === null) return null;
  const { width, height, channels, rows } = png;
  const seen = new Map<string, number>();
  for (const row of rows) {
    for (let x = 0; x < width; x++) {
      const k = row.toString("latin1", x * channels, (x + 1) * channels);
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
  }
  const count = width * height;
  let top = 0;
  for (const n of seen.values()) top = Math.max(top, n);
  return { count, dominantFraction: top / count };
}

/** A picture whose bottom is this much empty space is mostly not a picture of the thing. */
export const EMPTY_TAIL_LIMIT = 0.35;
/** Smaller pictures (an icon, a cropped element) are not judged: their empty space is their size. */
export const EMPTY_TAIL_MIN_HEIGHT = 300;

export interface Tail {
  readonly height: number;
  /** The share of the picture's height, from the bottom up, where every row is the same single colour. */
  readonly emptyFraction: number;
}

/** How much of the bottom of a PNG is one flat colour, edge to edge. */
export function pngEmptyTail(buf: Buffer): Tail | null {
  const png = decodePng(buf);
  if (png === null) return null;
  const { width, height, channels, rows } = png;
  const last = rows[height - 1]!;
  const colour = last.toString("latin1", 0, channels);
  let tail = 0;
  for (let y = height - 1; y >= 0; y--) {
    const row = rows[y]!;
    let flat = true;
    for (let x = 0; x < width && flat; x++) flat = row.toString("latin1", x * channels, (x + 1) * channels) === colour;
    if (!flat) break;
    tail++;
  }
  return { height, emptyFraction: tail / height };
}

/** The plain-words problem when the bottom of a screenshot is empty, or null. */
export function emptyTailProblem(file: string, t: Tail): string | null {
  if (t.height < EMPTY_TAIL_MIN_HEIGHT || t.emptyFraction < EMPTY_TAIL_LIMIT) return null;
  const pct = Math.round(t.emptyFraction * 100);
  return (
    `${file}: the bottom ${pct}% of the screenshot is empty space. ` +
    "If the page is meant to fill the screen, that is a fault in the change: fix it, then take the picture again. " +
    "If the page really ends there, take it again in a window that fits the page."
  );
}

/** Words that name the program's insides, not what a person sees: `mobile_390_waitlist`, `order_items_v2`. */
const INSIDE_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/;

/** The plain-words problem when a caption names an internal identifier, or null. */
export function captionProblem(line: string): string | null {
  const m = INSIDE_NAME.exec(line);
  if (m === null) return null;
  return `the line says "${m[0]}", which is a name from inside the program, not something a person sees. Say what the picture shows in everyday words.`;
}

/** The plain-words problem, or null when the image shows something. */
export function blankProblem(file: string, p: Pixels): string | null {
  if (p.dominantFraction <= BLANK_FRACTION_LIMIT) return null;
  return p.dominantFraction >= 1
    ? `${file}: the screenshot is a single colour, so it shows nothing; check the page rendered before capturing it. Wait until the page has drawn, then take the picture again.`
    : `${file}: the screenshot is blank (${(p.dominantFraction * 100).toFixed(1)}% one colour); check the page rendered before capturing it. Wait until the page has drawn, then take the picture again.`;
}

/** Judge a screenshot file: blank, or mostly empty at the bottom. Null when fine or when its format is not one this reads. */
export function screenshotProblem(file: string, absPath: string): string | null {
  try {
    const bytes = readFileSync(absPath);
    const px = pngUniformity(bytes);
    const blank = px === null ? null : blankProblem(file, px);
    if (blank !== null) return blank;
    const tail = pngEmptyTail(bytes);
    return tail === null ? null : emptyTailProblem(file, tail);
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- currency */

export const EVIDENCE_CURRENT = "taken at the final code";
export const EVIDENCE_STALE = "taken earlier; the code changed since";

/** A label, not a gate: how current a piece of evidence is. Null when either commit is unknown. */
export function evidenceCurrency(takenAtSha: string | undefined | null, headSha: string | undefined | null): string | null {
  if (!takenAtSha || !headSha) return null;
  const a = takenAtSha.toLowerCase();
  const b = headSha.toLowerCase();
  return a.startsWith(b) || b.startsWith(a) ? EVIDENCE_CURRENT : EVIDENCE_STALE;
}
